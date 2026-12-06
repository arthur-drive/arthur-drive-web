// 在網頁上預覽檔案。
//
// 預覽要帶登入憑證，<img>、<video> 的 src 帶不了標頭，所以先用 fetch 把內容讀成 Blob，
// 再用 blob: 網址顯示。可以預覽的類型與大小上限由服務決定（清單裡每個檔案的 preview 欄位），
// 回應的類型也是服務自己的對照表給的；文字只放進 textContent，不當成網頁解讀。
// SVG、HTML 這類可能夾帶程式的格式服務根本不給預覽，只能下載。

import * as api from "./api.js?v=1.1.0";
import { button, clear, h, icon } from "./dom.js?v=1.1.0";
import { formatBytes, formatTime } from "./format.js?v=1.1.0";

const STALL_MS = 30_000;

/**
 * 把一個檔案的預覽畫進 container。回傳一個函式：呼叫它停止載入並釋放記憶體。
 * file：{ name, path, size, mtime, preview }；onDownload：按「下載」時呼叫。
 */
export function renderPreview(container, { space, file, onDownload }) {
  const controller = new AbortController();
  let objectUrl = null;
  // 換到下一個檔案（或關掉預覽）之後，這一次還在路上的載入結果一律丟掉，不能蓋掉新的畫面。
  let cancelled = false;
  clear(container);

  const unsupported = (message) => {
    if (cancelled) return;
    clear(container).append(
      h(
        "div",
        { class: "preview-message" },
        icon(kindIcon(file.preview)),
        h("p", { text: message }),
        h("p", { class: "muted", text: [formatBytes(file.size), formatTime(file.mtime)].filter(Boolean).join(" · ") }),
        button({ icon: "download", text: "下載", kind: "primary", onclick: onDownload }),
      ),
    );
  };

  if (!file.preview) {
    unsupported("這種檔案不能在網頁上預覽，請下載後用電腦上的程式開啟。");
    return () => {};
  }
  if (file.preview === "pdf" && navigator.pdfViewerEnabled === false) {
    unsupported("這個瀏覽器不能在網頁裡顯示 PDF，請下載後開啟。");
    return () => {};
  }

  const progress = h("p", { class: "muted", text: "載入中…" });
  container.append(h("div", { class: "preview-message" }, h("div", { class: "spinner", "aria-hidden": "true" }), progress));

  load(space, file, controller, (received, total) => {
    progress.textContent = total ? `載入中 ${Math.floor((received / total) * 100)}%（${formatBytes(received)} / ${formatBytes(total)}）` : `載入中 ${formatBytes(received)}`;
  })
    .then(async (blob) => {
      if (cancelled) return;
      if (file.preview === "text") {
        const text = decodeText(new Uint8Array(await blob.arrayBuffer()));
        if (cancelled) return;
        clear(container).append(h("pre", { class: "preview-text", text }));
        return;
      }
      objectUrl = URL.createObjectURL(blob);
      const element = mediaElement(file.preview, objectUrl, file.name);
      element.addEventListener("error", () => unsupported("這個瀏覽器打不開這個檔案，請下載後開啟。"), { once: true });
      clear(container).append(element);
    })
    .catch((error) => {
      if (cancelled) return;
      if (error instanceof api.ApiError && (error.code === "preview_unsupported" || error.code === "too_large")) {
        unsupported(error.message);
        return;
      }
      clear(container).append(
        h(
          "div",
          { class: "preview-message" },
          icon("alert"),
          h("p", { text: `預覽載入失敗：${api.describeError(error)}` }),
          button({ icon: "download", text: "下載", onclick: onDownload }),
        ),
      );
    });

  return () => {
    cancelled = true;
    controller.abort();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = null;
  };
}

async function load(space, file, controller, onProgress) {
  const response = await api.request("GET", api.spaceUrl(space, "content", file.path), { raw: true, signal: controller.signal });
  const type = response.headers.get("Content-Type") || "";
  const total = Number(response.headers.get("Content-Length")) || file.size || 0;
  if (!response.body?.getReader) return response.blob();
  // 一邊讀一邊顯示進度；30 秒沒收到東西就放棄（連線卡住時 read() 會一直等下去）。
  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;
  let stalled = false;
  let stall = null;
  const arm = () => {
    clearTimeout(stall);
    stall = setTimeout(() => {
      stalled = true;
      controller.abort();
    }, STALL_MS);
  };
  arm();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.length;
      arm();
      onProgress(received, total);
    }
  } catch (error) {
    if (stalled) throw new Error("載入卡住了（30 秒沒有收到資料）");
    throw error;
  } finally {
    clearTimeout(stall);
  }
  return new Blob(chunks, { type });
}

function mediaElement(kind, url, name) {
  switch (kind) {
    case "image":
      return h("img", { class: "preview-image", src: url, alt: name });
    case "audio":
      return h("audio", { class: "preview-audio", src: url, controls: true, preload: "metadata" });
    case "video":
      return h("video", { class: "preview-video", src: url, controls: true, playsinline: true, preload: "metadata" });
    case "pdf":
      return h("iframe", { class: "preview-pdf", src: url, title: name });
    default:
      return h("p", { text: "這種檔案不能在網頁上預覽" });
  }
}

/** 文字檔的編碼：先當 UTF-8（含 BOM 的 UTF-16 也認得），不合法的話試 Big5（台灣的舊文字檔常見）。 */
export function decodeText(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  for (const encoding of ["utf-8", "big5"]) {
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(bytes);
    } catch {
      // 試下一個
    }
  }
  return new TextDecoder("utf-8").decode(bytes);
}

export function kindIcon(kind) {
  return { image: "image", text: "text", pdf: "pdf", audio: "audio", video: "video" }[kind] || "file";
}

// ---------------------------------------------------------------- 全螢幕的預覽

let current = null;

/**
 * 打開預覽。files：可以切換的檔案（目前資料夾照畫面順序的檔案）；index：先看哪一個。
 */
export function openPreview({ space, files, index, onDownload }) {
  closePreview();
  const stage = h("div", { class: "viewer-stage" });
  const title = h("h2", { class: "viewer-title" });
  const meta = h("span", { class: "viewer-meta" });
  const prev = button({ icon: "chevron-left", label: "上一個", kind: "icon viewer-nav prev", onclick: () => go(-1) });
  const next = button({ icon: "chevron-right", label: "下一個", kind: "icon viewer-nav next", onclick: () => go(1) });
  const overlay = h(
    "div",
    { class: "viewer", role: "dialog", "aria-modal": "true", "aria-label": "預覽" },
    h(
      "header",
      { class: "viewer-bar" },
      h("div", { class: "viewer-heading" }, title, meta),
      button({ icon: "download", text: "下載", kind: "viewer-download", onclick: () => onDownload(files[current.index]) }),
      button({ icon: "close", label: "關閉預覽", kind: "icon", onclick: closePreview }),
    ),
    stage,
    prev,
    next,
  );
  const onKey = (event) => {
    if (event.defaultPrevented || document.querySelector("dialog[open]")) return;
    if (event.key === "Escape") closePreview();
    else if (event.key === "ArrowLeft") go(-1);
    else if (event.key === "ArrowRight") go(1);
  };
  const returnFocus = document.activeElement;
  current = { overlay, stage, index, cleanup: () => {}, onKey, returnFocus };
  document.addEventListener("keydown", onKey);
  document.body.append(overlay);
  document.body.classList.add("viewer-open");
  show(index);
  overlay.querySelector(".viewer-bar .btn.icon")?.focus();

  function go(step) {
    const target = current.index + step;
    if (target >= 0 && target < files.length) show(target);
  }

  function show(position) {
    current.cleanup();
    current.index = position;
    const file = files[position];
    title.textContent = file.name;
    meta.textContent = [formatBytes(file.size), formatTime(file.mtime)].filter(Boolean).join(" · ");
    prev.hidden = position <= 0;
    next.hidden = position >= files.length - 1;
    current.cleanup = renderPreview(stage, { space, file, onDownload: () => onDownload(file) });
  }
}

export function closePreview() {
  if (!current) return;
  const { overlay, cleanup, onKey, returnFocus } = current;
  current = null;
  cleanup();
  document.removeEventListener("keydown", onKey);
  overlay.remove();
  document.body.classList.remove("viewer-open");
  if (returnFocus?.isConnected) returnFocus.focus();
}
