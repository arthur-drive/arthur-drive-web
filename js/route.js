// 網址 # 後面記著現在看的位置：
//   #item=代號                   某一個資料夾或檔案（誰複製都一樣，打開時照每個人自己的權限算）；
//                                登入後網址列一律顯示目前位置的這種網址，隨時可以直接複製給別人
//   #link=隨機碼&path=子資料夾   有連結就能看（不用登入）
//   #space=drive&path=相片/2026  登入後的雲端硬碟（擁有者）或某一筆分享（s12）：畫面裡點來點去時用，
//                                打開後網址列換成 #item=；舊的分享網址（#space=s12）照舊打得開
// 連結的隨機碼只放在 # 後面：瀏覽器不會把 # 後面送給 GitHub，也不會放進 Referer。

import { splitPath } from "./format.js?v=2.1.0";

/**
 * 網址代號的格式（服務發的 16 位元組隨機碼，base64url 22 個字）。格式不對的一律當成找不到、不送出：
 * 「.」「..」放進 /web/v1/items/<代號> 會被瀏覽器化簡成另一個 API 位置（還帶著登入憑證）。
 */
export function isItemCode(code) {
  return /^[A-Za-z0-9_-]{22}$/.test(String(code || ""));
}

export function parseRoute(hash) {
  const params = new URLSearchParams(String(hash || "").replace(/^#/, ""));
  const path = splitPath(params.get("path") || "").join("/");
  const link = (params.get("link") || "").trim();
  if (link) return { link, space: "link", path };
  const item = (params.get("item") || "").trim();
  if (item) return { link: null, item, space: null, path: "" };
  const space = (params.get("space") || "").trim();
  return { link: null, space: space || null, path: space ? path : "" };
}

export function formatRoute({ link = null, item = null, space = null, path = "" } = {}) {
  const params = new URLSearchParams();
  if (!link && !space && item) return `#item=${encodeURIComponent(item)}`;
  if (link) params.set("link", link);
  else if (space) params.set("space", space);
  const cleaned = splitPath(path).join("/");
  if (cleaned && (link || space)) params.set("path", cleaned);
  const text = params.toString();
  return text ? `#${text}` : "#";
}

/** 分享的空間（s12）→ 分享的編號；不是分享的空間回 null。 */
export function shareIdOf(space) {
  const match = /^s([1-9][0-9]*)$/.exec(String(space || ""));
  return match ? Number(match[1]) : null;
}

/** 打開舊的分享網址（#space=s12）時，改成服務說的那個位置（後面的子路徑接上去）。 */
export function ownerRouteFor(location, route) {
  return { space: location.space, path: [location.path, route.path].filter(Boolean).join("/") };
}

export function sameRoute(a, b) {
  if (a?.item || b?.item) {
    // 還沒換成空間與路徑的 #item=：代號一樣才算同一個。
    if (!a?.space || !b?.space) return (a?.item || null) === (b?.item || null);
  }
  return (a?.link || null) === (b?.link || null) && (a?.space || null) === (b?.space || null) && (a?.path || "") === (b?.path || "");
}
