// Google 登入。
//
// Google 給的登入憑證（ID token）大約一小時就過期，所以它只在登入當下用一次：馬上送到
// POST /web/v1/auth/login 換成阿舍雲自己發的登入憑證，之後所有請求都帶阿舍雲的憑證
// （閒置 90 天才過期，用著就不會過期）。Google 的憑證不存、不重用，也不做定時的靜默更新。
//
// 阿舍雲的憑證存在 localStorage：重新整理、開新分頁都還是登入的，按「登出」才清掉。

import * as api from "./api.js?v=1.2.0";
import { button, clear, h } from "./dom.js?v=1.2.0";
import * as store from "./store.js?v=1.2.0";

const GIS_SRC = "https://accounts.google.com/gsi/client";

let gisPromise = null;
let initializedFor = null;
let credentialHandler = null;

export function storedSession() {
  const session = store.load("session");
  return session && typeof session.token === "string" && session.token ? session : null;
}

export function clearSession() {
  store.remove("session");
  api.useToken(null);
}

function loadGis() {
  if (!gisPromise) {
    gisPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = GIS_SRC;
      script.async = true;
      script.onload = () => (window.google?.accounts?.id ? resolve(window.google.accounts.id) : reject(new Error("Google 登入沒有載入完成")));
      script.onerror = () => {
        gisPromise = null; // 下次再試
        script.remove();
        reject(new Error("載入不了 Google 登入（可能沒有網路，或被瀏覽器的擴充功能擋住了）"));
      };
      document.head.append(script);
    });
  }
  return gisPromise;
}

/** 載入並設定 Google 登入。clientId 來自服務的 ping（在阿舍雲管理裡設定），不寫死在網頁裡。 */
export async function setupGoogle(clientId) {
  const gis = await loadGis();
  if (initializedFor !== clientId) {
    gis.initialize({
      client_id: clientId,
      callback: (response) => credentialHandler?.(response.credential),
      auto_select: true,
      cancel_on_tap_outside: true,
      context: "signin",
      ux_mode: "popup",
      use_fedcm_for_prompt: true,
      itp_support: true,
    });
    initializedFor = clientId;
  }
  return gis;
}

/** Google 登入完成時（拿到 Google 的憑證）要做什麼。 */
export function onGoogleCredential(handler) {
  credentialHandler = handler;
}

export async function renderGoogleButton(container, clientId) {
  const gis = await setupGoogle(clientId);
  clear(container);
  gis.renderButton(container, {
    type: "standard",
    theme: "outline",
    size: "large",
    text: "signin_with",
    shape: "pill",
    logo_alignment: "left",
    locale: "zh-TW",
    width: 260,
  });
}

/** 沒有登入過的新分頁、新裝置：試一次 Google 的一鍵登入（不成功也沒關係，旁邊有按鈕）。 */
export async function promptOnce(clientId) {
  try {
    const gis = await setupGoogle(clientId);
    gis.prompt();
  } catch {
    // 按鈕那邊會顯示原因
  }
}

/** 拿 Google 的憑證換阿舍雲的登入憑證。換到就存起來，之後的請求都帶它。 */
export async function exchange(credential) {
  // 經由不公開的連結登入時把連結一起送：沒有被分享任何東西的帳號，只有這樣才登入得了（登入後也只看得到那條連結）。
  const link = api.currentLink();
  const json = link ? { credential, link } : { credential };
  const reply = await api.request("POST", "/web/v1/auth/login", { json, auth: false, retryOn401: false });
  const session = { token: reply.token, email: reply.email, name: reply.name || "" };
  store.save("session", session);
  api.setToken(session.token);
  return session;
}

/** 登出所有裝置：要等服務確定作廢了才清掉這裡的憑證（失敗時丟出錯誤，這裡維持登入）。 */
export async function signOutEverywhere() {
  await api.request("POST", "/web/v1/auth/logout-all", { retryOn401: false });
  signOut({ notify: false });
}

/** 登出：通知服務作廢這個憑證（不等回應），清掉存著的憑證，取消 Google 的自動登入。 */
export function signOut({ notify = true } = {}) {
  if (notify && storedSession()) {
    api.request("POST", "/web/v1/auth/logout", { timeout: 6000, retryOn401: false }).catch(() => {});
  }
  try {
    window.google?.accounts?.id?.disableAutoSelect();
  } catch {
    // Google 登入沒有載入過
  }
  clearSession();
}

// ---------------------------------------------------------------- 用到一半登入失效

let relogin = null;

/**
 * 請使用者重新登入（請求被回 401 時由 api.js 呼叫）。同時有好幾個請求被回 401 時只問一次，
 * 大家等同一個結果。成功時回傳新的登入資訊；使用者按取消時丟出 401 的錯誤。
 */
export function reauthenticate({ clientId, previousHandler }) {
  if (!relogin) {
    relogin = new Promise((resolve, reject) => {
      const slot = h("div", { class: "google-slot" });
      const problem = h("p", { class: "field-problem", "aria-live": "polite" });
      const dialog = h(
        "dialog",
        { class: "dialog", "aria-labelledby": "relogin-title" },
        h(
          "div",
          { class: "dialog-form" },
          h("h2", { id: "relogin-title", class: "dialog-title", text: "登入已失效" }),
          h("p", { class: "dialog-message", text: "請再用 Google 帳號登入一次，剛才的動作會接著完成。" }),
          slot,
          problem,
          h("div", { class: "dialog-actions" }, button({ text: "取消", onclick: () => finish(false) })),
        ),
      );
      let done = false;
      function finish(ok, session) {
        if (done) return;
        done = true;
        onGoogleCredential(previousHandler);
        dialog.close();
        dialog.remove();
        if (ok) resolve(session);
        else reject(new api.ApiError(401, "unauthorized", "登入已失效，請重新登入"));
      }
      dialog.addEventListener("cancel", (event) => {
        event.preventDefault();
        finish(false);
      });
      onGoogleCredential(async (credential) => {
        problem.textContent = "登入中…";
        try {
          finish(true, await exchange(credential));
        } catch (error) {
          problem.textContent = api.describeError(error);
        }
      });
      document.body.append(dialog);
      dialog.showModal();
      if (!clientId) {
        problem.textContent = "阿舍雲還沒設定 Google 登入";
        return;
      }
      renderGoogleButton(slot, clientId)
        .then(() => promptOnce(clientId))
        .catch((error) => {
          problem.textContent = error.message;
        });
    }).finally(() => {
      relogin = null;
    });
  }
  return relogin;
}
