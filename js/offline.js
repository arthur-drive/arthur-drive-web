// 阿舍雲不在線上的時候。
//
// 阿舍雲在一台家用電腦上：電腦睡著、關機、沒網路時就連不到，這是常態不是故障。這時照實說，
// 附上上次記下的上線時段，然後自己隔一段時間再試：15 秒、30 秒、1 分、2 分，之後每 5 分鐘；
// 下一個時段開始後 45 秒一定試一次（電腦被叫醒、連上網路要一點時間）。
// 分頁在背景時不試，回到前景、或瀏覽器說網路回來了，馬上試一次。
//
// 只有 ping 不用登入，所以重試都用 ping；一個開著的分頁最多每 15 秒一次，算不上負擔。

import * as api from "./api.js?v=1.2.0";
import { clear, h, icon } from "./dom.js?v=1.2.0";
import { formatIn, formatClock, formatTime, formatWindow } from "./format.js?v=1.2.0";
import * as store from "./store.js?v=1.2.0";

export const RETRY_DELAYS = [15_000, 30_000, 60_000, 120_000, 300_000];
export const AFTER_WINDOW_START = 45_000;

/** 記下服務給的上線時段（每次連上都更新），離線時拿來說明。 */
export function rememberSchedule(schedule) {
  if (!schedule || !Array.isArray(schedule.windows)) return;
  store.save("schedule", { windows: schedule.windows, awake_until: schedule.awake_until || null });
  store.save("lastOnline", new Date().toISOString());
}

/** 還沒結束的時段，照開始時間排好。 */
export function upcomingWindows(schedule, now = new Date()) {
  const windows = Array.isArray(schedule?.windows) ? schedule.windows : [];
  return windows
    .map((window) => ({ start: new Date(window.start), end: new Date(window.end) }))
    .filter((window) => !Number.isNaN(window.start.getTime()) && !Number.isNaN(window.end.getTime()) && window.end > now)
    .sort((a, b) => a.start - b.start);
}

/** 下一次重試要等多久（毫秒）。attempt 從 0 起算。 */
export function nextDelay(attempt, schedule, now = new Date()) {
  const backoff = RETRY_DELAYS[Math.min(attempt, RETRY_DELAYS.length - 1)];
  const next = upcomingWindows(schedule, now).find((window) => window.start > now);
  if (next) {
    const untilWindow = next.start - now + AFTER_WINDOW_START;
    if (untilWindow < backoff) return Math.max(untilWindow, RETRY_DELAYS[0]);
  }
  return backoff;
}

/** 照時段說明現在的情況。 */
export function describeSchedule(schedule, now = new Date()) {
  const windows = upcomingWindows(schedule, now);
  if (!windows.length) return { expected: false, current: null, next: null, windows: [] };
  const current = windows.find((window) => window.start <= now && now < window.end) || null;
  const next = windows.find((window) => window.start > now) || null;
  return { expected: Boolean(current), current, next, windows };
}

// ---------------------------------------------------------------- 畫面與重試

let watch = null;

export function isWatching() {
  return watch !== null;
}

/**
 * 開始顯示離線並自己重試。fullScreen：還沒顯示過任何資料（整個畫面換成離線說明）；
 * 否則在頂端顯示一條橫幅，原本的清單留著。連回來時呼叫 onBack()。
 */
export function start({ fullScreen, main, banner, onBack }) {
  if (watch) {
    watch.onBack = onBack;
    if (fullScreen && !watch.fullScreen) {
      watch.fullScreen = true;
      render();
    }
    return;
  }
  watch = { fullScreen, main, banner, onBack, attempt: 0, timer: null, dueAt: 0, checking: false };
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("online", tryNow);
  schedule();
}

export function stop() {
  if (!watch) return;
  clearTimeout(watch.timer);
  document.removeEventListener("visibilitychange", onVisibility);
  window.removeEventListener("online", tryNow);
  watch.banner.hidden = true;
  clear(watch.banner);
  watch = null;
}

function onVisibility() {
  if (document.visibilityState === "visible" && watch && Date.now() >= watch.dueAt) tryNow();
}

function schedule() {
  const delay = nextDelay(watch.attempt, store.load("schedule"));
  watch.dueAt = Date.now() + delay;
  clearTimeout(watch.timer);
  watch.timer = setTimeout(() => {
    // 分頁在背景就先不試，等回到前景（onVisibility）再試。
    if (document.visibilityState === "visible") tryNow();
  }, delay);
  render();
}

async function tryNow() {
  if (!watch || watch.checking) return;
  const current = watch;
  current.checking = true;
  render();
  let online = false;
  try {
    await api.ping();
    online = true;
  } catch (error) {
    // 有回應就算連得到：429（請求太多）、503（公開入口關閉）交給 onBack 之後的畫面處理。
    online = !(error instanceof api.OfflineError);
  }
  if (watch !== current) return;
  current.checking = false;
  if (online) {
    const { onBack } = current;
    stop();
    onBack();
    return;
  }
  current.attempt += 1;
  schedule();
}

function render() {
  if (!watch) return;
  const info = describeSchedule(store.load("schedule"));
  const retryText = watch.checking ? "正在重新連線…" : `${formatIn(watch.dueAt - Date.now())}自動再試（${formatClock(new Date(watch.dueAt))}）`;
  const retryButton = h(
    "button",
    { type: "button", class: "btn", disabled: watch.checking, onclick: tryNow },
    icon("refresh"),
    h("span", { text: "現在重試" }),
  );
  if (!watch.fullScreen) {
    watch.banner.hidden = false;
    clear(watch.banner).append(
      icon("cloud-off"),
      h("span", { class: "banner-text", text: `阿舍雲現在不在線上。${scheduleSentence(info)}${retryText}。` }),
      retryButton,
    );
    return;
  }
  watch.banner.hidden = true;
  const lastOnline = store.load("lastOnline");
  const list = info.windows.slice(0, 4).map((window) => h("li", { text: formatWindow(window) }));
  clear(watch.main).append(
    h(
      "section",
      { class: "notice" },
      h("div", { class: "notice-icon" }, icon("cloud-off")),
      h("h1", { text: "阿舍雲現在不在線上" }),
      h("p", { text: "阿舍雲放在一台家用電腦上，電腦睡著、關機或沒有網路的時候就連不到。" }),
      info.expected ? h("p", { text: "照平常的時段，現在應該在線上：可能是電腦關機了，或家裡的網路斷了。" }) : null,
      list.length ? h("div", { class: "notice-box" }, h("p", { class: "notice-label", text: "接下來的上線時段（你這裡的時間）" }), h("ul", { class: "windows" }, list)) : null,
      lastOnline ? h("p", { class: "muted", text: `上次連上：${formatTime(lastOnline)}` }) : null,
      h("p", { class: "muted", text: retryText }),
      h("div", { class: "notice-actions" }, retryButton),
    ),
  );
}

function scheduleSentence(info) {
  if (info.expected) return "照時段現在應該在線上，可能是電腦關機或網路斷了。";
  if (info.next) return `下一次上線：${formatWindow(info.next)}。`;
  return "";
}
