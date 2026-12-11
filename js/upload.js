// 上傳：一次傳一個檔案，右下角顯示每個檔案的進度。
//
// 每個檔案先問阿舍雲能不能收（POST .../uploads：權限、大小、空間、同名的檔案），被拒絕的就不送內容：
// 瀏覽器的上傳送到一半被拒絕時，常常只看得到「連線中斷」，讀不到原因。同名的檔案先問要不要覆蓋。
// 送的時候 60 秒沒有進度就放棄；斷線時用 ping 分辨「阿舍雲不見了」還是「這次的連線斷了」。
// 網頁不做離線佇列（關掉分頁就沒了），失敗的檔案可以按「重試」。
//
// 檔案內容不在瀏覽器裡算 SHA-256：瀏覽器的 Web Crypto 不能一段一段算，1 GB 的檔案要整個讀進記憶體。
// 完整性靠 HTTPS 與服務核對大小；服務收完才換上新檔，正式位置不會出現半個檔案。

import * as api from "./api.js?v=1.2.0";
import { choiceDialog } from "./dialogs.js?v=1.2.0";
import { button, clear, h, icon } from "./dom.js?v=1.2.0";
import { baseName, formatBytes } from "./format.js?v=1.2.0";

const STALL_MS = 60_000;
const CONFIRM_WAIT_MS = 300_000; // 全部送出之後，等阿舍雲核對、換上新檔的時間

class Cancelled extends Error {
  constructor() {
    super("已取消");
    this.name = "Cancelled";
  }
}

class Stalled extends Error {
  constructor(confirming) {
    super(confirming ? "阿舍雲太久沒有確認" : "上傳卡住了（60 秒沒有進度）");
    this.name = "Stalled";
    this.confirming = confirming;
  }
}

const ACTIVE = new Set(["waiting", "checking", "uploading"]);

let panel = null;
let hooks = {};
const jobs = [];
let running = false;
let overwriteChoice = null; // 這一批裡「之後同名的都這樣處理」
let collapsed = false;
let nextId = 1;

/** panel：右下角的區塊；onUploaded(space, path)：有檔案傳完；onOffline()：阿舍雲不見了。 */
export function init(options) {
  panel = options.panel;
  hooks = options;
  window.addEventListener("beforeunload", (event) => {
    if (!busy()) return;
    event.preventDefault();
    event.returnValue = ""; // 舊版瀏覽器要這一行才會問
  });
}

export function busy() {
  return jobs.some((job) => ACTIVE.has(job.state));
}

/**
 * 換了身分（登出、換帳號、打開連結）：清掉已經結束的項目，上一個身分的檔名不留在畫面上。
 * cancelActive：連還沒傳完的也取消（登出時：作廢的憑證送不出去，只會再跳出重新登入）。
 */
export function forgetFinished({ cancelActive = false } = {}) {
  if (cancelActive) for (const job of jobs) cancel(job);
  for (let index = jobs.length - 1; index >= 0; index -= 1) {
    if (!ACTIVE.has(jobs[index].state)) jobs.splice(index, 1);
  }
  overwriteChoice = null;
  render();
}

/**
 * 排進上傳。items：[{ file, path, name? }]，path 是檔案在這個空間裡的完整位置（含檔名）。
 * overwrite：已經問過要覆蓋（例如「上傳新版本」）。
 */
/**
 * 排上傳。batch：{ id, root }，一次上傳整個資料夾時給，同一批的每個檔案都帶 X-Arthur-Batch 與
 * X-Arthur-Batch-Root，服務把這一批記成一筆活動紀錄（root 是資料夾在空間裡的路徑）。
 */
export function enqueue(space, items, { overwrite = false, batch = null } = {}) {
  if (!items.length) return;
  if (!busy()) overwriteChoice = null;
  for (const item of items) {
    jobs.push({
      id: nextId++,
      space,
      path: item.path,
      name: item.name || baseName(item.path) || item.file.name,
      file: item.file,
      identity: hooks.identity?.() ?? null, // 排進來時的身分：換了之後不送（見 sameIdentity）
      overwrite,
      batch,
      state: "waiting",
      retryable: true,
      loaded: 0,
      confirming: false,
      message: "",
      xhr: null,
      controller: null,
      view: null,
    });
  }
  collapsed = false;
  render();
  pump();
}

async function pump() {
  if (running) return;
  running = true;
  try {
    for (let job = nextWaiting(); job; job = nextWaiting()) await run(job);
  } finally {
    running = false;
    render();
  }
}

function nextWaiting() {
  return jobs.find((job) => job.state === "waiting");
}

async function run(job) {
  job.state = "checking";
  job.message = "";
  job.loaded = 0;
  job.confirming = false;
  job.controller = new AbortController();
  render();
  try {
    if (!sameIdentity(job)) throw new api.IdentityChanged();
    const check = await api.request("POST", `/web/v1/spaces/${encodeURIComponent(job.space)}/uploads`, {
      json: { path: job.path, size: job.file.size },
      signal: job.controller.signal,
    });
    if (check.exists && !job.overwrite && !(await agreeToOverwrite(job))) return;
    let xhr = await send(job);
    if (xhr.status === 401 && hooks.reauthenticate) {
      await hooks.reauthenticate();
      xhr = await send(job);
    }
    if (xhr.status === 409 && responseBody(xhr)?.error === "exists" && !job.overwrite) {
      // 問過之後到送出之間，有人放了同名的檔案進來
      if (!(await agreeToOverwrite(job))) return;
      xhr = await send(job);
    }
    if (xhr.status < 200 || xhr.status >= 300) throw xhrError(xhr);
    job.state = "done";
    job.loaded = job.file.size;
    hooks.onUploaded?.(job.space, job.path);
  } catch (error) {
    await fail(job, error);
  } finally {
    job.xhr = null;
    job.controller = null;
    render();
  }
}

/** 同名的檔案：照這一批記住的選擇，或問使用者。不覆蓋時把這個檔案標成略過，回傳 false。 */
async function agreeToOverwrite(job) {
  let choice = overwriteChoice;
  if (!choice) {
    const more = jobs.some((other) => other !== job && other.state === "waiting");
    const answer = await choiceDialog({
      title: "已經有同名的檔案",
      message: `「${job.name}」已經在這個資料夾裡。要用新的檔案覆蓋嗎？舊的檔案會移到阿舍雲的垃圾桶，擁有者救得回來。`,
      choices: [
        { value: "skip", label: "略過" },
        { value: "overwrite", label: "覆蓋", primary: true },
      ],
      remember: more ? "之後同名的檔案都這樣處理" : null,
    });
    choice = answer?.value || "skip";
    if (answer?.remember) overwriteChoice = choice;
  }
  if (job.state !== "checking" && job.state !== "uploading") return false; // 問的時候被取消了
  if (choice !== "overwrite") {
    job.state = "skipped";
    job.message = "已略過（有同名的檔案）";
    return false;
  }
  job.overwrite = true;
  return true;
}

/** 現在的身分跟排進來時一樣（憑證是整個頁面共用的，送的當下才讀）。 */
function sameIdentity(job) {
  return !hooks.identity || hooks.identity() === job.identity;
}

function send(job) {
  return new Promise((resolve, reject) => {
    // 問過能不能收、要不要覆蓋之後才送內容：中間換了身分就不送。
    if (!sameIdentity(job)) {
      reject(new api.IdentityChanged());
      return;
    }
    const xhr = new XMLHttpRequest();
    job.xhr = xhr;
    job.state = "uploading";
    job.loaded = 0;
    job.confirming = false;
    render();
    xhr.open("PUT", api.apiUrl(api.spaceUrl(job.space, "content", job.path)));
    for (const [name, value] of Object.entries(api.authHeaders())) xhr.setRequestHeader(name, value);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    if (job.overwrite) xhr.setRequestHeader("X-Arthur-Overwrite", "1");
    if (job.batch) {
      xhr.setRequestHeader("X-Arthur-Batch", job.batch.id);
      // 整串一起編碼（「/」也編成 %2F），標頭只放得下 ASCII。
      xhr.setRequestHeader("X-Arthur-Batch-Root", encodeURIComponent(job.batch.root));
    }
    let timer = null;
    let stalled = false;
    const arm = (milliseconds) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        stalled = true;
        xhr.abort();
      }, milliseconds);
    };
    xhr.upload.addEventListener("progress", (event) => {
      job.loaded = event.loaded;
      arm(STALL_MS);
      update(job);
    });
    xhr.upload.addEventListener("load", () => {
      job.loaded = job.file.size;
      job.confirming = true;
      arm(CONFIRM_WAIT_MS);
      update(job);
    });
    xhr.addEventListener("load", () => {
      clearTimeout(timer);
      resolve(xhr);
    });
    xhr.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new api.OfflineError("network"));
    });
    xhr.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(stalled ? new Stalled(job.confirming) : new Cancelled());
    });
    arm(STALL_MS);
    xhr.send(job.file);
  });
}

async function fail(job, error) {
  job.retryable = true;
  if (job.state === "cancelled" || error instanceof Cancelled || error?.name === "AbortError") {
    job.state = "cancelled";
    job.message = "已取消";
    return;
  }
  job.state = "failed";
  if (error instanceof api.IdentityChanged) {
    job.message = "換了身分，沒有送出（回到原本的連結或帳號後可以重試）";
    return;
  }
  if (error instanceof api.OfflineError || error instanceof Stalled) {
    job.message = "確認阿舍雲還在不在…";
    render();
    let online = true;
    try {
      await api.ping();
    } catch (pingError) {
      online = !(pingError instanceof api.OfflineError);
    }
    if (!online) {
      job.message = "沒有送完：阿舍雲不在線上";
      stopWaiting("沒有送出：阿舍雲不在線上");
      hooks.onOffline?.();
      return;
    }
    job.message = error instanceof Stalled ? `${error.message}，可以重試` : "連線中斷了，可以重試";
    return;
  }
  if (error instanceof api.ApiError && error.status === 401) {
    job.message = "沒有登入，沒有送出";
    stopWaiting("沒有登入，沒有送出");
    return;
  }
  job.message = api.describeError(error);
  // 名稱不對、沒有權限、檔案太大、有同名的資料夾、要放的資料夾不見了：重試也一樣，不給重試。
  // 空間已滿（507）、忙碌（503）、太頻繁（429）等一下就可能好，可以重試。
  if (error instanceof api.ApiError && error.status >= 400 && error.status < 500 && ![401, 408, 429].includes(error.status)) job.retryable = false;
}

function canRetry(job) {
  if (!sameIdentity(job)) return false; // 重試也要用排進來時的身分
  return job.state === "cancelled" || (job.state === "failed" && job.retryable);
}

function stopWaiting(message) {
  for (const job of jobs) {
    if (job.state === "waiting") {
      job.state = "failed";
      job.message = message;
    }
  }
}

function responseBody(xhr) {
  try {
    return JSON.parse(xhr.responseText);
  } catch {
    return null;
  }
}

function xhrError(xhr) {
  const data = responseBody(xhr);
  return new api.ApiError(
    xhr.status,
    data?.error || `http_${xhr.status}`,
    data?.message || `阿舍雲回應了錯誤（${xhr.status}）`,
    api.parseRetryAfter(xhr.getResponseHeader("Retry-After")),
  );
}

function cancel(job) {
  if (!ACTIVE.has(job.state)) return;
  job.state = "cancelled";
  job.message = "已取消";
  job.controller?.abort();
  job.xhr?.abort();
  render();
}

function retry(targets) {
  for (const job of targets) {
    job.state = "waiting";
    job.message = "";
  }
  collapsed = false;
  render();
  pump();
}

// ---------------------------------------------------------------- 拖進來的檔案與資料夾

/**
 * 從拖放拿出檔案，資料夾會展開。一定要在 drop 事件裡直接呼叫：事件結束後 dataTransfer 就讀不到了。
 * 回傳 { files: [{ file, rel }], dirs: [相對路徑], hasDirs }。
 */
export function readDrop(dataTransfer) {
  const entries = [];
  for (const item of dataTransfer.items || []) {
    if (item.kind !== "file") continue;
    const entry = item.webkitGetAsEntry?.();
    if (entry) entries.push(entry);
  }
  if (!entries.length) {
    const files = [...(dataTransfer.files || [])].map((file) => ({ file, rel: file.name }));
    return Promise.resolve({ files, dirs: [], hasDirs: false });
  }
  return walk(entries);
}

async function walk(entries) {
  const files = [];
  const dirs = [];
  async function visit(entry, prefix) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isFile) {
      files.push({ file: await new Promise((resolve, reject) => entry.file(resolve, reject)), rel });
    } else if (entry.isDirectory) {
      dirs.push(rel);
      const reader = entry.createReader();
      // readEntries 一次只給一部分（Chrome 一次最多 100 個），要讀到空的為止。
      for (;;) {
        const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length) break;
        for (const child of batch) await visit(child, rel);
      }
    }
  }
  for (const entry of entries) await visit(entry, "");
  return { files, dirs, hasDirs: dirs.length > 0 };
}

/** 從「選擇資料夾」拿到的檔案（webkitRelativePath 是「資料夾/子資料夾/檔名」）。 */
/**
 * 資料夾選擇器選到的檔案。瀏覽器不會列出沒有檔案的資料夾（webkitdirectory 只給檔案），
 * 所以這條路建不出空的資料夾；拖進來的（readDrop）才看得到。
 */
export function readFolderInput(fileList) {
  return [...fileList].map((file) => ({ file, rel: file.webkitRelativePath || file.name }));
}

// ---------------------------------------------------------------- 畫面

function render() {
  if (!panel) return;
  if (!jobs.length) {
    panel.hidden = true;
    clear(panel);
    return;
  }
  panel.hidden = false;
  const active = busy();
  const done = jobs.filter((job) => job.state === "done").length;
  const skipped = jobs.filter((job) => job.state === "skipped").length;
  const unsent = jobs.filter((job) => job.state === "failed" || job.state === "cancelled").length;
  const retryable = jobs.filter(canRetry);
  let title;
  if (active) title = `上傳中 ${done} / ${jobs.length}`;
  else if (unsent) title = `${done} 個完成，${unsent} 個沒有傳`;
  else if (skipped) title = done ? `${done} 個完成，${skipped} 個略過` : `略過 ${skipped} 個同名的檔案`;
  else title = `上傳完成（${done} 個）`;
  const head = h(
    "div",
    { class: "uploads-head" },
    h("h2", { class: "uploads-title", text: title }),
    retryable.length ? button({ text: "全部重試", kind: "small", onclick: () => retry(retryable) }) : null,
    button({ icon: collapsed ? "chevron-up" : "chevron-down", label: collapsed ? "展開" : "收起", kind: "icon", onclick: toggle }),
    active ? null : button({ icon: "close", label: "關閉", kind: "icon", onclick: closePanel }),
  );
  clear(panel).append(head);
  if (!collapsed) panel.append(h("ul", { class: "uploads-list" }, jobs.map(row)));
}

function row(job) {
  const status = h("span", { class: "upload-status" });
  const bar = h("span", { class: "bar-fill" });
  const meter = h("span", { class: "bar", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-label": `${job.name} 的進度` }, bar);
  let action = null;
  if (ACTIVE.has(job.state)) action = button({ icon: "close", label: `取消上傳 ${job.name}`, kind: "icon small", onclick: () => cancel(job) });
  else if (canRetry(job)) action = button({ icon: "refresh", label: `重試 ${job.name}`, kind: "icon small", onclick: () => retry([job]) });
  const element = h(
    "li",
    { class: `upload upload-${job.state}` },
    h("span", { class: "upload-icon" }, icon(stateIcon(job.state))),
    h("span", { class: "upload-body" }, h("span", { class: "upload-name", text: job.name, title: job.path || job.name }), meter, status),
    action,
  );
  job.view = { element, status, bar, meter };
  update(job);
  return element;
}

/** 只更新一列（進度事件很頻繁，不要每次重畫整個清單）。 */
function update(job) {
  if (!job.view) return;
  const { status, bar, meter } = job.view;
  const total = job.file.size;
  const percent = total ? Math.min(100, Math.floor((job.loaded / total) * 100)) : job.state === "done" ? 100 : 0;
  meter.hidden = job.state !== "uploading";
  bar.style.setProperty("width", `${percent}%`);
  meter.setAttribute("aria-valuenow", String(percent));
  status.textContent = statusText(job, percent);
}

function statusText(job, percent) {
  switch (job.state) {
    case "waiting":
      return `等待中 · ${formatBytes(job.file.size)}`;
    case "checking":
      return "確認阿舍雲能不能收…";
    case "uploading":
      return job.confirming ? "等阿舍雲核對、存好…" : `${percent}% · ${formatBytes(job.loaded)} / ${formatBytes(job.file.size)}`;
    case "done":
      return `完成 · ${formatBytes(job.file.size)}`;
    default:
      return job.message;
  }
}

function stateIcon(state) {
  return { done: "check", failed: "alert", cancelled: "close", skipped: "skip", uploading: "upload", checking: "upload" }[state] || "clock";
}

function toggle() {
  collapsed = !collapsed;
  render();
}

function closePanel() {
  if (busy()) return;
  jobs.length = 0;
  render();
}
