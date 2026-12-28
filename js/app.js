// 阿舍雲的網頁：啟動、登入狀態、網址與畫面切換。
//
// 網頁本身放在 GitHub Pages，資料全部向阿舍雲的公開入口要：電腦睡著時頁面照樣打得開，
// 能照實說「現在不在線上」。檔案內容與檔名都不經過 GitHub。

import * as api from "./api.js?v=2.1.0";
import * as auth from "./auth.js?v=2.1.0";
import * as browser from "./browser.js?v=2.1.0";
import { API_BASE } from "./config.js?v=2.1.0";
import { closeMenu, confirmDialog, showMenu, toast } from "./dialogs.js?v=2.1.0";
import { button, clear, h, icon } from "./dom.js?v=2.1.0";
import { formatDay, formatTime } from "./format.js?v=2.1.0";
import * as offline from "./offline.js?v=2.1.0";
import { closePreview } from "./preview.js?v=2.1.0";
import { formatRoute, isItemCode, ownerRouteFor, parseRoute, sameRoute, shareIdOf } from "./route.js?v=2.1.0";
import { SESSION_KEY } from "./store.js?v=2.1.0";
import * as uploads from "./upload.js?v=2.1.0";

const main = document.getElementById("main");
const banner = document.getElementById("banner");
const accountBox = document.getElementById("account");

const state = {
  mode: null, // "user"（Google 登入）或 "link"（經由連結：公開，或不公開＋登入）
  info: null, // ping 的結果：{ google_client_id, login_ready }
  me: null, // { email, role, spaces }
  link: null, // { name, kind, access, email, expires_at }
  spaces: [],
  route: parseRoute(location.hash),
  openedOnlySpace: false, // 只被分享一個項目時，剛登入已經自動打開過它（之後點回最上層就停在清單）
  shown: false, // 已經顯示過資料：之後斷線只在頂端顯示橫幅，不把整個畫面換掉
};
let bootGeneration = 0;
let hiddenSince = null;

browser.init({
  main,
  mode: () => state.mode,
  spaces: () => state.spaces,
  linkCode: () => state.route.link,
  navigate,
  hrefFor: formatRoute,
  onOffline: (fullScreen) => goOffline(fullScreen),
  reboot: () => boot(),
  onPlace,
  identity,
});

uploads.init({
  panel: document.getElementById("uploads"),
  onUploaded: (space, path) => browser.uploaded(space, path),
  onOffline: () => goOffline(false),
  reauthenticate: () => reauthenticate(),
  identity,
});

/**
 * 現在是用哪個身分在操作：經由哪一條連結，或登入的是哪個帳號。
 * 憑證是整個頁面共用的，排好的上傳與一次刪好幾個都是一個一個送：開始時記下身分，每送一個前比對，
 * 換了（打開另一條連結、別的分頁換帳號或登出）就停，不讓剩下的帶著新的身分送進另一個地方。
 * 網址一換就算換了（boot 換好憑證之前），寧可多停一次。
 */
function identity() {
  if (state.route.link) return `link:${state.route.link}`;
  return `user:${auth.storedSession()?.email || ""}`;
}

api.setReauthenticate(() => reauthenticate());

// ---------------------------------------------------------------- 啟動

async function boot() {
  const generation = ++bootGeneration;
  const stale = () => generation !== bootGeneration;
  offline.stop();
  closePreview();
  closeMenu();
  state.route = parseRoute(location.hash);
  if (!API_BASE) {
    showNotice({ icon: "alert", title: "網頁還沒設定好", message: "js/config.js 的 API_BASE 還沒填阿舍雲公開入口的網址。" });
    return;
  }
  // 經由連結時先不帶登入憑證：公開的連結用不到它（0.2.0 的服務看到憑證會當成登入的人而打不開連結），
  // 服務說要登入（不公開的連結）才帶上。
  if (state.route.link) api.useLink(state.route.link);
  else api.useToken(auth.storedSession()?.token);
  if (!state.shown) showLoading("連線中…");
  try {
    state.info = await api.ping();
    if (stale()) return;
    if (state.route.link) await bootLink(stale);
    else await bootUser(stale);
  } catch (error) {
    if (!stale()) bootFailed(error);
  }
}

async function bootLink(stale) {
  state.mode = "link";
  state.me = null;
  let info;
  try {
    try {
      info = await api.request("GET", "/web/v1/link", { retryOn401: false });
    } catch (error) {
      const token = auth.storedSession()?.token;
      if (!(error instanceof api.ApiError && error.code === "login_required" && token)) throw error;
      // 不公開的連結，這個瀏覽器已經登入過：帶著登入憑證再問一次。
      api.useLink(state.route.link, token);
      info = await api.request("GET", "/web/v1/link", { retryOn401: false });
    }
  } catch (error) {
    if (stale()) return;
    // 不公開的連結：沒登入（或登入已失效）就顯示登入畫面，登入後回到這個連結。
    if (error instanceof api.ApiError && error.status === 401) {
      if (error.code !== "login_required") auth.clearSession();
      api.useLink(state.route.link);
      state.link = null; // 頂端不要留著上一個連結的資訊
      showLocked({ viaLink: true, message: error.code === "login_required" ? "" : "登入已失效，請重新登入。" });
      return;
    }
    throw error;
  }
  if (stale()) return;
  offline.rememberSchedule(info.schedule);
  state.link = info;
  // 連結的權限由服務決定（檢視，或擁有者設成可以編輯的資料夾）；畫面上的按鈕照它顯示，真正的關卡在服務。
  state.spaces = [{ id: "link", name: info.name, kind: info.kind, role: info.role === "editor" ? "editor" : "viewer" }];
  renderAccount();
  state.shown = true;
  await showRoute();
}

async function bootUser(stale) {
  state.mode = "user";
  state.link = null;
  if (!auth.storedSession()) {
    state.me = null;
    showLocked();
    return;
  }
  let me;
  try {
    me = await api.request("GET", "/web/v1/me", { retryOn401: false });
  } catch (error) {
    if (stale()) return;
    if (error instanceof api.ApiError && error.status === 401) {
      auth.clearSession();
      showLocked({ message: "登入已失效，請重新登入。" });
      return;
    }
    throw error;
  }
  if (stale()) return;
  offline.rememberSchedule(me.schedule);
  state.me = me;
  state.spaces = me.spaces;
  renderAccount();
  state.shown = true;
  await showRoute();
}

function bootFailed(error) {
  if (error instanceof api.OfflineError) {
    goOffline(!state.shown);
    return;
  }
  if (!(error instanceof api.ApiError)) {
    console.error(error);
    showNotice({ icon: "alert", title: "網頁發生了錯誤", message: String(error?.message || error), actions: [button({ text: "重新整理", kind: "primary", onclick: () => location.reload() })] });
    return;
  }
  state.shown = false;
  renderAccount();
  switch (error.code) {
    case "public_disabled":
      showNotice({ icon: "lock", title: "阿舍雲暫時不對外開放", message: "擁有者暫時關掉了對外的入口，之後再來看看。", actions: [button({ icon: "refresh", text: "重試", onclick: boot })] });
      return;
    case "origin_not_allowed":
      showNotice({ icon: "alert", title: "這個網頁還不能使用阿舍雲", message: "這個網頁的網址沒有在阿舍雲管理裡登記。請擁有者在阿舍雲管理的「設定」填上網頁網址。" });
      return;
    case "link_invalid":
      showNotice({ icon: "link", title: "這個連結不能用了", message: "連結無效、已停用或已過期。請向分享給你的人要一個新的連結。" });
      return;
    case "no_access":
    case "forbidden":
      showNotice({
        icon: "lock",
        title: "沒有權限",
        message: error.message,
        actions: [button({ icon: "logout", text: "換一個帳號登入", kind: "primary", onclick: signOut })],
      });
      return;
    default:
      if (api.isBusy(error)) {
        const seconds = error.retryAfter || 30;
        showNotice({ icon: "clock", title: "阿舍雲現在很忙", message: `約 ${seconds} 秒後自動再試。`, actions: [button({ icon: "refresh", text: "現在重試", onclick: boot })] });
        const generation = bootGeneration;
        setTimeout(() => {
          if (generation === bootGeneration) boot();
        }, seconds * 1000);
        return;
      }
      showNotice({ icon: "alert", title: "阿舍雲回應了錯誤", message: api.describeError(error), actions: [button({ icon: "refresh", text: "重試", onclick: boot })] });
  }
}

function goOffline(fullScreen) {
  offline.start({
    fullScreen: fullScreen || !state.shown,
    main,
    banner,
    onBack: () => {
      if (state.shown && browser.current()) browser.refresh({ quiet: true });
      else boot();
    },
  });
}

// ---------------------------------------------------------------- 網址

function navigate(route, { replace = false } = {}) {
  const hash = formatRoute(route);
  if (replace) {
    history.replaceState(null, "", hash);
    onRouteChange();
  } else if (location.hash !== hash) {
    location.hash = hash; // 觸發 hashchange
  } else {
    onRouteChange();
  }
}

/** 打開了一個位置，服務給了它的網址代號：網址列換成 #item=<代號>（不多一筆上一頁的紀錄）。 */
function onPlace({ space, path, item }) {
  if (state.mode !== "user" || !item) return;
  if (state.route.space !== space || (state.route.path || "") !== (path || "")) return; // 已經換到別的位置了
  state.route = { ...state.route, item };
  const hash = formatRoute({ item });
  if (location.hash !== hash) history.replaceState(null, "", hash);
}

function onRouteChange() {
  const next = parseRoute(location.hash);
  const previous = state.route;
  state.route = next;
  closePreview();
  const switchedIdentity = (next.link || null) !== (previous.link || null) || (next.link ? state.mode !== "link" : state.mode === "link");
  if (switchedIdentity) uploads.forgetFinished(); // 上一個身分的上傳紀錄（檔名）不留在畫面上
  if (switchedIdentity || !state.shown) {
    boot();
    return;
  }
  if (!sameRoute(next, previous) || !browser.current()) showRoute().catch((error) => bootFailed(error));
}

async function showRoute() {
  const { route } = state;
  if (state.mode === "link") {
    await browser.open("link", route.path);
    return;
  }
  if (route.item && !route.space) {
    // #item=<代號>：問服務這個項目對這個人要從哪裡打開（照他自己的權限）。
    let place;
    if (!isItemCode(route.item)) {
      showItemNotFound(); // 格式不對的一定找不到，不送出（見 isItemCode）
      return;
    }
    try {
      place = await api.request("GET", `/web/v1/items/${encodeURIComponent(route.item)}`);
    } catch (error) {
      if (!(error instanceof api.ApiError && error.code === "item_not_found")) throw error;
      if (state.route === route) showItemNotFound();
      return;
    }
    if (state.route !== route) return; // 等的時候已經換到別的位置了
    // 每次都問服務，不記住代號對到的位置：項目可能已經被改名或搬走（上一頁回到舊的 #item= 也一樣）。
    route.space = place.space;
    route.path = place.path;
  }
  if (!route.space) {
    // 只被分享一個項目的人，剛登入時直接打開它；之後從路徑點回「阿舍雲端硬碟」就停在清單。
    if (state.spaces.length === 1 && !state.openedOnlySpace) {
      state.openedOnlySpace = true;
      navigate({ space: state.spaces[0].id, path: "" }, { replace: true });
      return;
    }
    browser.showSpaces(state.spaces);
    return;
  }
  if (!hasSpace(route.space)) {
    // 分頁打開之後才分享給這個人的：清單是打開時拿的，先重新拿一次。
    await refreshSpaces();
    if (state.route !== route) return;
  }
  if (!hasSpace(route.space)) {
    // 舊的分享網址（#space=s<編號>）而且不是那一筆的成員：擁有者打開它在雲端硬碟裡的位置；其他人照那筆分享
    // 現在的位置、用自己的權限找要從哪裡打開（例如有上層資料夾的人打開別人那筆子資料夾的網址）。
    const shareId = shareIdOf(route.space);
    if (shareId !== null) {
      try {
        const location = await api.request("GET", `/web/v1/shares/${shareId}/location`);
        if (state.route !== route) return;
        if (hasSpace(location.space)) {
          navigate(ownerRouteFor(location, route), { replace: true });
          return;
        }
        // 換到的空間還是不在清單裡：不再導過去（會一直繞圈），照「找不到」。
      } catch (error) {
        if (!(error instanceof api.ApiError && (error.status === 404 || error.status === 403))) throw error;
      }
    }
    showItemNotFound();
    return;
  }
  await browser.open(route.space, route.path);
}

function hasSpace(id) {
  return state.spaces.some((space) => space.id === id);
}

/** 重新拿一次這個人能進的空間（分頁打開之後才分享給他的不在舊的清單裡）。 */
async function refreshSpaces() {
  const me = await api.request("GET", "/web/v1/me");
  state.me = me;
  state.spaces = me.spaces;
}

window.addEventListener("hashchange", onRouteChange);

// ---------------------------------------------------------------- 登入

function showLocked({ message = "", viaLink = false } = {}) {
  browser.forget();
  state.shown = false;
  renderAccount();
  const slot = h("div", { class: "google-slot" });
  const status = h("p", { class: "login-status", "aria-live": "polite", text: message });
  // 不公開的連結：任何 Google 帳號都能登入，登入後只看得到這個連結。登入的帳號會被記下（擁有者看得到誰打開過）。
  const notes = viaLink
    ? [
        h("li", { text: "可以用任何 Google 帳號登入。" }),
        h("li", { text: "擁有者看得到哪些帳號打開過這個連結。" }),
        h("li", { text: "登入後只看得到這個連結裡的東西。" }),
      ]
    : [
        h("li", { text: "請確認登入的是對方分享時填的那個信箱。" }),
        h("li", { text: "只有擁有者分享過的 Google 帳號才能登入。" }),
        h("li", { text: "拿到的是公開連結的話，直接打開那個連結就好，不用登入。" }),
      ];
  clear(main).append(
    h(
      "section",
      { class: "notice login" },
      h("img", { class: "login-logo", src: "img/icon-192.png", alt: "", width: "96", height: "96" }),
      h("h1", { text: "阿舍雲" }),
      h("p", { class: "login-lead", text: viaLink ? "這個連結要登入才能看。" : "請登入以檢視你收到分享的檔案。" }),
      slot,
      status,
      h("ul", { class: "notice-box login-notes" }, notes),
    ),
  );
  // 前端的鎖只是外觀：沒登入時服務本來就不給任何資料（每個請求都在服務那邊檢查）。
  const clientId = state.info?.google_client_id;
  if (!state.info?.login_ready || !clientId) {
    status.textContent = "阿舍雲還沒設定 Google 登入。請擁有者在阿舍雲管理的「設定」填上 Google 用戶端 ID 與擁有者的帳號。";
    return;
  }
  auth.onGoogleCredential((credential) => signIn(credential, status));
  auth
    .renderGoogleButton(slot, clientId)
    .then(() => auth.promptOnce(clientId))
    .catch((error) => {
      status.textContent = error.message;
    });
}

async function signIn(credential, status) {
  status.textContent = "登入中…";
  try {
    await auth.exchange(credential);
  } catch (error) {
    const text = loginProblem(error);
    status.textContent = text;
    toast(text, { kind: "error", timeout: 8000 });
    return;
  }
  boot();
}

function loginProblem(error) {
  if (error instanceof api.ApiError) {
    if (error.code === "no_access" && api.currentLink()) return `${error.message}（這個連結可能已經停用或到期）。`;
    if (error.code === "no_access") return `${error.message}。請確認登入的是對方分享時填的那個信箱。`;
    if (error.status === 401) return "Google 登入沒有通過驗證，請再試一次。";
  }
  return `登入失敗：${api.describeError(error)}`;
}

/** 用到一半登入失效（請求被回 401）：跳出重新登入的對話框，換到新的憑證後原本的請求會再送一次。 */
async function reauthenticate() {
  const before = state.me?.email || state.link?.email;
  const session = await auth.reauthenticate({
    clientId: state.info?.google_client_id,
    previousHandler: null,
  });
  if (before && session.email !== before) {
    // 換成另一個帳號：能看的東西不一樣，整個重新開始。原本那個請求不用新帳號重送（不然會用另一個人的身分寫進去）。
    uploads.forgetFinished();
    setTimeout(() => {
      hideScreen();
      boot();
    }, 0);
    throw new api.IdentityChanged();
  }
  return session;
}

/**
 * 登出、換人：先把畫面收起來。連不到服務時 boot 換不掉畫面（只在頂端加橫幅），不先收的話，
 * 原本的檔名和帳號會一直留在畫面上，看起來像沒有登出。
 */
function hideScreen() {
  state.me = null;
  state.link = null;
  state.spaces = [];
  state.shown = false;
  browser.forget();
  renderAccount();
}

async function signOut(event, { everywhere = false } = {}) {
  event?.stopPropagation(); // 登出鈕在帳號選單裡：不要讓點擊冒泡回去又把選單打開
  closeMenu();
  if (everywhere) {
    const ok = await confirmDialog({
      title: "要登出所有裝置嗎？",
      message: `這個帳號在每一台電腦、手機、App 上的登入都會失效，包括這裡；之後要用時再登入一次就好。${uploads.busy() ? "還沒傳完的檔案會被取消。" : ""}`,
      confirm: "全部登出",
      danger: true,
    });
    if (!ok) return;
  } else if (uploads.busy()) {
    const ok = await confirmDialog({ title: "還有檔案在上傳", message: "登出會取消還沒傳完的檔案。要登出嗎？", confirm: "登出", danger: true });
    if (!ok) return;
  }
  if (everywhere) {
    try {
      await auth.signOutEverywhere();
    } catch (error) {
      toast(`沒有登出：${api.describeError(error)}`, { kind: "error" });
      return;
    }
  }
  // 先取消上傳：不然還在排隊的檔案會用作廢的憑證送出，被回 401 後又跳出重新登入。
  uploads.forgetFinished({ cancelActive: true });
  if (!everywhere) auth.signOut();
  hideScreen();
  boot();
}

// 別的分頁登入、登出了：跟著重新開始（只在用 Google 登入時；看公開連結的分頁不受影響）。
window.addEventListener("storage", (event) => {
  if (event.key !== SESSION_KEY || state.mode === "link") return;
  if (auth.storedSession()?.email !== state.me?.email) hideScreen();
  boot();
});

// ---------------------------------------------------------------- 頂端的帳號

function renderAccount() {
  clear(accountBox);
  if (state.mode === "link" && state.link) {
    const at = state.link.expires_at;
    const expires = at ? `到 ${formatTime(at)} 為止` : "不會過期";
    const signedIn = state.link.access === "signed_in";
    const kind = signedIn ? "不公開連結" : "公開連結";
    const who = signedIn ? "拿到連結又登入的人" : "拿到連結的人";
    // 手機的頂端放不下完整的日期時間：窄的畫面改顯示短的那一個（CSS 切換）。
    accountBox.append(
      h(
        "span",
        { class: "chip", title: state.link.role === "editor" ? `${who}都能看、上傳、刪除（${expires}）` : `${who}都能看（${expires}）` },
        icon("link"),
        h("span", { class: "chip-long", text: `${kind} · ${expires}` }),
        h("span", { class: "chip-short", text: at ? `${kind} · ${formatDay(at)}到期` : kind }),
      ),
    );
    if (signedIn && state.link.email) {
      const trigger = h(
        "button",
        { type: "button", class: "account-button", "aria-haspopup": "menu", "aria-expanded": "false", title: state.link.email },
        h("span", { class: "avatar", "aria-hidden": "true", text: state.link.email.trim().charAt(0).toUpperCase() }),
        h("span", { class: "account-email", text: state.link.email }),
      );
      trigger.addEventListener("click", () => {
        showMenu(trigger, [
          { icon: "info", text: state.link.email, onclick: () => {} },
          null,
          { icon: "logout", text: "登出", onclick: () => signOut() },
          { icon: "logout", text: "登出所有裝置", onclick: () => signOut(null, { everywhere: true }) },
        ]);
      });
      accountBox.append(appLink(), trigger);
    }
    return;
  }
  const session = auth.storedSession();
  if (state.mode !== "user" || !session) return;
  const trigger = h(
    "button",
    { type: "button", class: "account-button", "aria-haspopup": "menu", "aria-expanded": "false", title: session.email },
    h("span", { class: "avatar", "aria-hidden": "true", text: (session.name || session.email || "?").trim().charAt(0).toUpperCase() }),
    h("span", { class: "account-email", text: session.email }),
  );
  trigger.addEventListener("click", () => {
    showMenu(trigger, [
      { icon: "info", text: state.me?.role === "owner" ? `${session.email}（擁有者）` : session.email, onclick: () => {} },
      null,
      { icon: "logout", text: "登出", onclick: () => signOut() },
      { icon: "logout", text: "登出所有裝置", onclick: () => signOut(null, { everywhere: true }) },
    ]);
  });
  accountBox.append(appLink(), trigger);
}

/** 登入後頂端的「下載APP版」，放在信箱左邊。頁尾也有連到同一頁的連結，但清單長的時候要捲到最下面才看得到。 */
function appLink() {
  return h("a", { class: "app-link", href: "download.html" }, icon("download"), h("span", { text: "下載APP版" }));
}

// ---------------------------------------------------------------- 共用的畫面

function showLoading(text) {
  clear(main).append(h("section", { class: "notice" }, h("div", { class: "spinner", "aria-hidden": "true" }), h("p", { class: "muted", text })));
}

/** 網址打不開：不存在、不見了、在垃圾桶、沒有權限都是同一句話（服務也不透露是哪一種）。不放換帳號的按鈕。 */
function showItemNotFound() {
  showNotice({
    icon: "lock",
    title: "找不到這個項目",
    message: "找不到這個項目，或你目前登入的帳號沒有權限。",
    actions: [button({ icon: "folder", text: "回到阿舍雲端硬碟", kind: "primary", onclick: () => navigate({ space: null, path: "" }) })],
  });
}

function showNotice({ icon: iconName, title, message, actions = [] }) {
  browser.forget();
  clear(main).append(
    h(
      "section",
      { class: "notice" },
      h("div", { class: "notice-icon" }, icon(iconName)),
      h("h1", { text: title }),
      h("p", { text: message }),
      actions.length ? h("div", { class: "notice-actions" }, actions) : null,
    ),
  );
}

// 回到這個分頁時（離開超過一分鐘），重新整理正在看的資料夾：別人可能已經改過了。
// 不做定時重新整理：沒人在看的時候不必一直問。
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    hiddenSince = Date.now();
    return;
  }
  const away = hiddenSince ? Date.now() - hiddenSince : 0;
  hiddenSince = null;
  if (away > 60_000 && state.shown && !offline.isWatching() && browser.current()) browser.refresh({ quiet: true });
});

document.querySelector(".brand")?.addEventListener("click", (event) => {
  event.preventDefault();
  if (state.mode === "link") navigate({ link: state.route.link, path: "" });
  else navigate({ space: state.spaces.length === 1 ? state.spaces[0].id : null, path: "" });
});

// 把檔案拖到不能放的地方（只能檢視的資料夾、頂端、登入畫面），瀏覽器預設會直接打開那個檔案、
// 離開阿舍雲：整頁攔下來，游標顯示「不能放」。能放的資料夾清單自己先處理（defaultPrevented）。
for (const type of ["dragover", "drop"]) {
  window.addEventListener(type, (event) => {
    if (event.defaultPrevented || ![...(event.dataTransfer?.types || [])].includes("Files")) return;
    event.preventDefault();
    if (type === "dragover") event.dataTransfer.dropEffect = "none";
  });
}

boot();
