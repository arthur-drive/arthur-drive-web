// 網址 # 後面記著現在看的位置：
//   #link=隨機碼&path=子資料夾   有連結就能看（不用登入）
//   #space=drive&path=相片/2026  登入後的雲端硬碟（擁有者）或某一筆分享（s12）
// 公開連結的隨機碼只放在 # 後面：瀏覽器不會把 # 後面送給 GitHub，也不會放進 Referer。

import { splitPath } from "./format.js";

export function parseRoute(hash) {
  const params = new URLSearchParams(String(hash || "").replace(/^#/, ""));
  const path = splitPath(params.get("path") || "").join("/");
  const link = (params.get("link") || "").trim();
  if (link) return { link, space: "link", path };
  const space = (params.get("space") || "").trim();
  return { link: null, space: space || null, path: space ? path : "" };
}

export function formatRoute({ link = null, space = null, path = "" } = {}) {
  const params = new URLSearchParams();
  if (link) params.set("link", link);
  else if (space) params.set("space", space);
  const cleaned = splitPath(path).join("/");
  if (cleaned && (link || space)) params.set("path", cleaned);
  const text = params.toString();
  return text ? `#${text}` : "#";
}

export function sameRoute(a, b) {
  return (a?.link || null) === (b?.link || null) && (a?.space || null) === (b?.space || null) && (a?.path || "") === (b?.path || "");
}
