// 跟阿舍雲公開入口說話的唯一出口。
//
// - 每個請求都有逾時；連不到、逾時、或回應被瀏覽器擋下（例如代理伺服器回的錯誤頁沒有 CORS 標頭）
//   一律丟 OfflineError，由畫面決定要顯示離線還是重試。
// - 服務回的錯誤（JSON 的 {error, message}）丟 ApiError，message 是服務寫好的中文，可以直接顯示。
// - 帶登入憑證的請求被回 401：請 reauthenticate（重新登入）換新的憑證，再把同一個請求重送一次。
//   這件事只在這裡做，所有呼叫的地方都不必各自處理。

import { API_BASE } from "./config.js?v=1.2.0";
import { encodePath } from "./format.js?v=1.2.0";

export const PING_TIMEOUT = 6000;
const DEFAULT_TIMEOUT = 20000;

export class ApiError extends Error {
  constructor(status, code, message, retryAfter = null, details = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
    this.details = details; // 回應裡其他的欄位（例如 archive_too_large 的 limit、size）
  }
}

/** 連不到阿舍雲：逾時（reason = "timeout"）或連線失敗（"network"）。 */
export class OfflineError extends Error {
  constructor(reason) {
    super(reason === "timeout" ? "阿舍雲沒有回應" : "連不到阿舍雲");
    this.name = "OfflineError";
    this.reason = reason;
  }
}

/** 排好的工作（上傳、一次刪好幾個）做到一半換了身分（另一條連結、另一個帳號、登出）：剩下的不再送出。 */
export class IdentityChanged extends Error {
  constructor() {
    super("已經換了身分，沒有送出");
    this.name = "IdentityChanged";
  }
}

const credentials = { token: null, link: null };
let reauthenticate = null;

/** 登入後的請求帶 Authorization: Bearer。 */
export function useToken(token) {
  credentials.token = token || null;
  credentials.link = null;
}

/**
 * 經由連結的請求帶 X-Arthur-Link。不公開的連結還要登入：有登入憑證就一起帶（公開的連結服務不看它）。
 */
export function useLink(code, token = null) {
  credentials.link = code || null;
  credentials.token = token || null;
}

/** 登入（或重新登入）換到新的憑證：只換憑證，經由的連結不變。 */
export function setToken(token) {
  credentials.token = token || null;
}

/** 目前經由的連結（登入時一起送，沒有被分享任何東西的帳號才登入得了不公開的連結）。 */
export function currentLink() {
  return credentials.link;
}

/** 收到 401 時呼叫：成功時已經換好新的憑證；使用者不重新登入時丟出錯誤。 */
export function setReauthenticate(handler) {
  reauthenticate = handler;
}

export function authHeaders() {
  const headers = {};
  if (credentials.link) headers["X-Arthur-Link"] = credentials.link;
  if (credentials.token) headers.Authorization = `Bearer ${credentials.token}`;
  return headers;
}

export function apiUrl(path) {
  return API_BASE.replace(/\/+$/, "") + path;
}

/** /web/v1/spaces/<space>/<kind>[/<路徑>]（根目錄不加結尾的斜線）。 */
export function spaceUrl(space, kind, path = "") {
  const tail = encodePath(path);
  return `/web/v1/spaces/${encodeURIComponent(space)}/${kind}${tail ? `/${tail}` : ""}`;
}

/** 連得到，但阿舍雲說「請求太多」（429）：這不是離線，等一下再試就好。 */
export function isBusy(error) {
  return error instanceof ApiError && (error.status === 429 || error.code === "busy");
}

/**
 * 送一個請求，回傳解析好的 JSON（raw: true 時回傳 Response，給預覽一邊讀一邊顯示進度）。
 * signal：呼叫的人自己取消時用（例如關掉預覽），這時丟的是 AbortError，不是 OfflineError。
 */
export async function request(method, path, options = {}) {
  const { json, timeout = DEFAULT_TIMEOUT, signal, auth = true, retryOn401 = true, raw = false } = options;
  // 標頭在第一個 await 之前就決定好：登出時先送出登出的請求、再清掉憑證，請求帶的仍是舊的憑證。
  const headers = auth ? authHeaders() : {};
  const sentToken = Boolean(headers.Authorization);
  let body;
  if (json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(json);
  }
  const response = await send(apiUrl(path), { method, headers, body }, timeout, signal);
  if (response.status === 401 && sentToken && retryOn401 && reauthenticate) {
    await reauthenticate();
    return request(method, path, { ...options, retryOn401: false });
  }
  if (!response.ok) throw await toError(response);
  if (raw) return response;
  if (response.status === 204) return null;
  return response.json();
}

/** 服務在不在線上（不用登入；有憑證就帶著，已登入的人不會用到沒登入的次數上限）。 */
export function ping() {
  return request("GET", "/web/v1/ping", { timeout: PING_TIMEOUT, retryOn401: false });
}

async function send(url, init, timeout, signal) {
  if (signal?.aborted) throw signal.reason ?? new DOMException("已取消", "AbortError");
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeout);
  // 呼叫的人的 signal 一直接著，不在拿到回應後拔掉：讀內容（預覽的大檔）讀到一半取消也要停得下來。
  signal?.addEventListener("abort", () => controller.abort(signal.reason), { once: true });
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      mode: "cors",
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
    });
  } catch (error) {
    if (signal?.aborted) throw signal.reason ?? new DOMException("已取消", "AbortError");
    throw new OfflineError(timedOut ? "timeout" : "network");
  } finally {
    // 逾時只管「等到回應的開頭」：之後讀內容由呼叫的人自己看有沒有進度。
    clearTimeout(timer);
  }
}

export async function toError(response) {
  let code = `http_${response.status}`;
  let message = `阿舍雲回應了錯誤（${response.status}）`;
  let details = {};
  try {
    const data = await response.json();
    if (data && typeof data.error === "string") code = data.error;
    if (data && typeof data.message === "string" && data.message) message = data.message;
    if (data && typeof data === "object") details = data;
  } catch {
    // 不是 JSON
  }
  return new ApiError(response.status, code, message, parseRetryAfter(response.headers.get("Retry-After")), details);
}

export function parseRetryAfter(value) {
  const seconds = Number.parseInt(value || "", 10);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

/** 錯誤要給人看的一句話。 */
export function describeError(error) {
  if (error instanceof OfflineError) return "阿舍雲現在不在線上";
  if (error instanceof ApiError) {
    if (error.status === 429 && error.retryAfter) return `${error.message}（約 ${error.retryAfter} 秒後）`;
    return error.message;
  }
  if (error?.name === "AbortError") return "已取消";
  return error?.message || String(error);
}
