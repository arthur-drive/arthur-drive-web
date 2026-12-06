// 大圖示模式的縮圖：服務做好的 WebP（GET …/thumbnail/<路徑>）。
//
// - <img src> 帶不了 Authorization，所以用 api.request 拿成 blob，再給 blob 網址。
// - 只載捲到看得到的（IntersectionObserver），同時最多 PARALLEL 張：服務做縮圖的只有兩條執行緒，
//   一次丟幾十張會卡住其他請求。
// - 同一個資料夾裡重畫（排序、過濾、背景重新整理）沿用已經拿到的；換資料夾時全部丟掉、
//   還沒回來的取消，blob 網址 revoke 掉。
// - 做不出縮圖（415）或其他錯誤就留著原本的類型圖示；連不上、太多請求不記成失敗，下次重畫再試。

import * as api from "./api.js?v=1.1.0";

export const PARALLEL = 4;

let folderKey = null;
let controller = new AbortController();
let cache = new Map(); // key → blob 網址
let failed = new Set();
let observer = null;
const waiting = []; // { key, url, slot }
let active = 0;

/** 換到另一個資料夾（或離開清單）：丟掉這個資料夾的縮圖。 */
export function reset(key = null) {
  if (key !== null && key === folderKey) return;
  folderKey = key;
  controller.abort();
  controller = new AbortController();
  for (const url of cache.values()) URL.revokeObjectURL(url);
  cache = new Map();
  failed = new Set();
  waiting.length = 0;
  observer?.disconnect();
  observer = null;
}

/** 這次重畫之前：之前登記的格子都不在畫面上了。 */
export function unobserveAll() {
  observer?.disconnect();
  observer = null;
  waiting.length = 0;
}

/**
 * 登記一個格子：slot 是放圖示的元素，捲進畫面時換成縮圖。
 * entry 的 size 與 mtime 放進 key：檔案換了內容就重新拿。
 */
export function watch(slot, space, path, entry) {
  const key = `${space}\u0000${path}\u0000${entry.size}\u0000${entry.mtime}`;
  if (failed.has(key)) return;
  const known = cache.get(key);
  if (known) {
    show(slot, known);
    return;
  }
  if (!observer) {
    observer = new IntersectionObserver(
      (records) => {
        for (const record of records) {
          if (!record.isIntersecting) continue;
          observer.unobserve(record.target);
          const item = record.target._thumb;
          if (item) waiting.push(item);
        }
        pump();
      },
      { rootMargin: "200px" },
    );
  }
  slot._thumb = { key, url: api.spaceUrl(space, "thumbnail", path), slot };
  observer.observe(slot);
}

function pump() {
  while (active < PARALLEL && waiting.length) {
    const item = waiting.shift();
    if (!item.slot.isConnected) continue;
    const known = cache.get(item.key);
    if (known) {
      show(item.slot, known);
      continue;
    }
    active += 1;
    const { signal } = controller;
    load(item, signal).finally(() => {
      active -= 1;
      pump();
    });
  }
}

async function load(item, signal) {
  try {
    const response = await api.request("GET", item.url, { raw: true, signal, timeout: 70_000 });
    const blob = await response.blob();
    if (signal.aborted) return;
    const url = URL.createObjectURL(blob);
    cache.set(item.key, url);
    if (item.slot.isConnected) show(item.slot, url);
  } catch (error) {
    if (signal.aborted || error?.name === "AbortError") return;
    if (error instanceof api.OfflineError || api.isBusy(error)) return; // 等下次重畫再試
    failed.add(item.key); // 415 no_thumbnail 或其他錯：留著類型圖示
  }
}

function show(slot, url) {
  const img = document.createElement("img");
  img.className = "thumb-img";
  img.alt = "";
  img.decoding = "async";
  img.src = url;
  slot.replaceChildren(img);
  slot.classList.add("has-thumb");
}
