// 網頁的單元測試：在瀏覽器裡跑（要透過網頁伺服器打開 tests/index.html，ES module 不能從 file:// 載入）。
// 只測不碰網路的部分；api.request 的測試把 fetch 換成假的，測完換回來。
// 結果顯示在頁面上，也放在 window.testResults（{ passed, failed, failures }），方便用工具讀。

import * as api from "../js/api.js?v=1.4.0";
import { SEARCH_TRUNCATED, archiveTooLarge, photoShareType, forget as forgetFolder, init as initBrowser, open as openFolder, resultLocation, roleNote, settleLimited, uploadBatch, useDownloadOpener } from "../js/browser.js?v=1.4.0";
import { appendChildren, button, clear, h, icon } from "../js/dom.js?v=1.4.0";
import * as format from "../js/format.js?v=1.4.0";
import { filterEntries, normalizeSort, rangeBetween, sortEntries, toggleSort, typeName } from "../js/listing.js?v=1.4.0";
import { AFTER_WINDOW_START, RETRY_DELAYS, describeSchedule, nextDelay, upcomingWindows } from "../js/offline.js?v=1.4.0";
import { decodeText, kindIcon } from "../js/preview.js?v=1.4.0";
import { formatRoute, isItemCode, ownerRouteFor, parseRoute, sameRoute, shareIdOf } from "../js/route.js?v=1.4.0";
import * as store from "../js/store.js?v=1.4.0";
import { enqueue as enqueueUploads, forgetFinished as forgetUploads, init as initUploads, readDrop, readFolderInput } from "../js/upload.js?v=1.4.0";

// ---------------------------------------------------------------- 小小的測試工具

const tests = [];

function test(name, fn) {
  tests.push({ name, fn });
}

function show(value) {
  if (typeof value === "string") return JSON.stringify(value);
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function eq(actual, expected, label = "") {
  if (!Object.is(actual, expected)) throw new Error(`${label ? `${label}：` : ""}得到 ${show(actual)}，應該是 ${show(expected)}`);
}

function same(actual, expected, label = "") {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${label ? `${label}：` : ""}得到 ${show(actual)}，應該是 ${show(expected)}`);
}

function ok(condition, label) {
  if (!condition) throw new Error(label);
}

async function rejects(promise, check, label) {
  let error = null;
  try {
    await promise;
  } catch (caught) {
    error = caught;
  }
  ok(error, `${label}：應該要失敗，卻成功了`);
  check(error);
}

/** 暫時把 fetch 換成 handler(url, init)，回傳換回來的函式。 */
function fakeFetch(handler) {
  const original = window.fetch;
  const calls = [];
  window.fetch = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init, calls.length);
  };
  return {
    calls,
    restore() {
      window.fetch = original;
      api.useToken(null);
      api.setReauthenticate(null);
    },
  };
}

function jsonResponse(status, body, headers = {}) {
  return new Response(body === null ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

// 2026/12/4 是星期五。都用本地時間建立，跟跑測試的電腦在哪個時區無關。
const at = (month, day, hour = 0, minute = 0) => new Date(2026, month - 1, day, hour, minute);
const NOW = at(12, 4, 10, 0);

// ---------------------------------------------------------------- format.js

test("formatBytes：跟服務的 rules.format_bytes 逐字相同", () => {
  const cases = [
    [0, "0 bytes"],
    [1, "1 bytes"],
    [1023, "1023 bytes"],
    [1024, "1.0 KB"],
    [1280, "1.2 KB"], // 剛好 1.25：取偶數
    [1792, "1.8 KB"], // 剛好 1.75：取偶數
    [2304, "2.2 KB"], // 剛好 2.25：取偶數
    [1536, "1.5 KB"],
    [99 * 1024, "99.0 KB"],
    [100 * 1024, "100 KB"],
    [100.5 * 1024, "100 KB"], // 剛好 100.5：取偶數
    [101.5 * 1024, "102 KB"],
    [1024 ** 2, "1.0 MB"],
    [500 * 1024 ** 3, "500 GB"],
    [1024 ** 4, "1.0 TB"],
    [2048 * 1024 ** 4, "2048 TB"],
  ];
  for (const [count, expected] of cases) eq(format.formatBytes(count), expected, String(count));
});

test("roleNote：檢視、編輯；可以編輯的公開連結另外寫資料夾的上限", () => {
  eq(roleNote("viewer"), "你可以檢視與下載這裡的檔案。");
  eq(roleNote("editor"), "你可以在這裡上傳檔案與資料夾、新增資料夾、改名、搬移、刪除。");
  eq(roleNote("editor", { limit: 1024 ** 3, used: 1536 * 1024 }), "你可以在這裡上傳檔案與資料夾、新增資料夾、改名、搬移、刪除。這個資料夾最多放 1.0 GB，已經用了 1.5 MB（刪掉的檔案也算在內）。");
  eq(roleNote("editor", { limit: null, used: 0 }), "你可以在這裡上傳檔案與資料夾、新增資料夾、改名、搬移、刪除。", "上限壞掉時不寫");
});

test("countText、formatExactBytes：資料夾資訊與一次刪好幾個的數目", () => {
  eq(format.countText({ folders: 12, files: 3456 }), "12 個資料夾、3,456 個檔案");
  eq(format.countText({ folders: 0, files: 1 }), "1 個檔案");
  eq(format.countText({ folders: 2, files: 0 }), "2 個資料夾");
  eq(format.countText({}), "空的");
  eq(format.formatExactBytes(3456789012), "3,456,789,012 位元組");
  eq(format.formatExactBytes(-1), "");
});

test("rangeBetween：Shift＋點一下選中間的全部，往上往下都可以", () => {
  same(rangeBetween(["a", "b", "c", "d"], "b", "d"), ["b", "c", "d"]);
  same(rangeBetween(["a", "b", "c", "d"], "d", "b"), ["b", "c", "d"]);
  same(rangeBetween(["a", "b"], "不在了", "a"), ["a"], "起點被過濾掉時只選點的那一個");
  same(rangeBetween(["a", "b"], "a", "不在"), []);
});

test("settleLimited：同時最多跑 limit 個，結果照原本的順序，失敗的不影響其他", async () => {
  let running = 0;
  let peak = 0;
  const replies = await settleLimited([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
    running += 1;
    peak = Math.max(peak, running);
    await new Promise((resolve) => setTimeout(resolve, 5 + (n % 3) * 5));
    running -= 1;
    if (n === 4) throw new Error("四");
    return n * 10;
  });
  eq(peak, 3);
  same(replies.map((r) => r.status), ["fulfilled", "fulfilled", "fulfilled", "rejected", "fulfilled", "fulfilled", "fulfilled"]);
  eq(replies[6].value, 70);
  eq(replies[3].reason.message, "四");
  eq((await settleLimited([], 3, async () => 1)).length, 0);
});

test("resultLocation：搜尋結果寫相對於開始找的資料夾的位置；最上層找的前面加分享名稱", () => {
  eq(resultLocation("相片/2026/春/a.jpg", "相片"), "2026 / 春");
  eq(resultLocation("相片/a.jpg", "相片"), "（這裡）");
  eq(resultLocation("a.jpg", ""), "（這裡）");
  eq(resultLocation("2026/a.jpg", "", "家族共用"), "家族共用 / 2026");
  eq(resultLocation("a.jpg", "", "家族共用"), "家族共用");
  eq(SEARCH_TRUNCATED.includes("200"), true, "跟服務的上限一樣");
});

test("formatBytes：不是數字、負數、無限大時是空的", () => {
  for (const value of [-1, Number.NaN, Infinity, "12", null, undefined]) eq(format.formatBytes(value), "", show(value));
});

test("formatTime、formatClock：看的人所在地的時間；沒有時間時是空的", () => {
  eq(format.formatTime(at(12, 4, 14, 5)), "2026/12/04 14:05");
  eq(format.formatTime(at(1, 2, 3, 4).toISOString()), "2026/01/02 03:04", "ISO 字串");
  eq(format.formatClock(at(12, 4, 9, 0)), "09:00");
  for (const value of [null, undefined, "", "不是時間"]) {
    eq(format.formatTime(value), "", show(value));
    eq(format.formatClock(value), "", show(value));
  }
});

test("formatDay：今天、明天，其他的寫日期與星期", () => {
  eq(format.formatDay(at(12, 4, 23, 59), NOW), "今天");
  eq(format.formatDay(at(12, 4, 0, 0), NOW), "今天");
  eq(format.formatDay(at(12, 5, 0, 0), NOW), "明天");
  eq(format.formatDay(at(12, 6, 9, 0), NOW), "12/6（日）");
  eq(format.formatDay(at(12, 3, 9, 0), NOW), "12/3（四）", "昨天也寫日期");
  eq(format.formatDay(at(1, 1, 9, 0), NOW), "1/1（四）");
  eq(format.formatDay(null, NOW), "");
});

test("formatWindow：同一天、到午夜（寫 24:00）、跨過午夜、別天", () => {
  const window = (start, end) => ({ start: start.toISOString(), end: end.toISOString() });
  eq(format.formatWindow(window(at(12, 4, 9), at(12, 5, 0)), NOW), "今天 09:00–24:00");
  eq(format.formatWindow(window(at(12, 4, 22), at(12, 5, 6)), NOW), "今天 22:00–明天 06:00");
  eq(format.formatWindow(window(at(12, 5, 9), at(12, 5, 18)), NOW), "明天 09:00–18:00");
  eq(format.formatWindow(window(at(12, 6, 9), at(12, 7, 0)), NOW), "12/6（日） 09:00–24:00");
  eq(format.formatWindow({ start: "壞掉", end: at(12, 5).toISOString() }, NOW), "");
  eq(format.formatWindow(null, NOW), "");
});

test("formatIn：秒、分鐘、小時", () => {
  eq(format.formatIn(0), "約 1 秒後");
  eq(format.formatIn(30_000), "約 30 秒後");
  eq(format.formatIn(59_400), "約 59 秒後");
  eq(format.formatIn(59_600), "約 1 分鐘後");
  eq(format.formatIn(90_000), "約 2 分鐘後");
  eq(format.formatIn(3_600_000), "約 1 小時後");
});

test("路徑：多的斜線拿掉，上一層、最後一段、接起來", () => {
  same(format.splitPath("/相片//2026/"), ["相片", "2026"]);
  same(format.splitPath(null), []);
  // 「.」「..」丟掉：不然 fetch 會把網址裡的 .. 往上收，請求跑到另一個 API
  same(format.splitPath("../a/./b/.."), ["a", "b"]);
  same(format.splitPath("..."), ["..."]);
  eq(format.joinPath("a/", "/b", "", "c/d"), "a/b/c/d");
  eq(format.parentPath("a/b/c.txt"), "a/b");
  eq(format.parentPath("a"), "");
  eq(format.parentPath(""), "");
  eq(format.baseName("a/b/c.txt"), "c.txt");
  eq(format.baseName(""), "");
});

test("encodePath：每一段各自編碼，斜線留著", () => {
  eq(format.encodePath("相片/2026 #1/a?b&c%.txt"), "%E7%9B%B8%E7%89%87/2026%20%231/a%3Fb%26c%25.txt");
  eq(format.encodePath("/a//b/"), "a/b");
});

test("photoShareType：iPhone、iPad 上的圖片、影片才存進照片，其他照舊下載", () => {
  const iphone = { apple: true, canShare: () => true };
  eq(photoShareType("IMG_0001.JPG", iphone), "image/jpeg");
  eq(photoShareType("a.heic", iphone), "image/heic");
  eq(photoShareType("影片.MOV", iphone), "video/quicktime");
  eq(photoShareType("報告.pdf", iphone), null, "不是圖片或影片");
  eq(photoShareType("jpg", iphone), null, "沒有副檔名");
  eq(photoShareType(".png", iphone), null, "點開頭的是名稱，不是副檔名");
  eq(photoShareType("a.jpg", { apple: false, canShare: () => true }), null, "Android 與電腦直接下載（Android 的相簿會列出下載資料夾）");
  eq(photoShareType("a.jpg", { apple: true, canShare: () => false }), null, "瀏覽器不能分享檔案就照舊下載");
});

test("stemLength：改名時只選檔名、不選副檔名", () => {
  eq(format.stemLength("報告.final.pdf"), 8);
  eq(format.stemLength(".env"), 4);
  eq(format.stemLength("README"), 6);
});

test("nameProblem：可以用的名稱", () => {
  for (const name of ["報告.txt", "Mac 檔名 (1).pdf", "CONSOLE", "COM10", "LPT", "con-tent.txt", ".env", "a".repeat(255)]) {
    eq(format.nameProblem(name), null, name);
  }
});

test("nameProblem：空的、. 與 ..、太長", () => {
  eq(format.nameProblem(""), "名稱不能是空的");
  eq(format.nameProblem("   "), "名稱不能是空的");
  eq(format.nameProblem(null), "名稱不能是空的");
  eq(format.nameProblem("."), "名稱不能是 . 或 ..");
  eq(format.nameProblem(".."), "名稱不能是 . 或 ..");
  eq(format.nameProblem("a".repeat(256)), "名稱太長，最多 255 個字元");
});

test("nameProblem：Windows 不能用的字元、結尾的句點與空白", () => {
  for (const name of ["a/b", "a\\b", "a:b", "a*b", "a?b", 'a"b', "a<b", "a>b", "a|b", "a\u0001b", "a\u001fb"]) {
    ok(format.nameProblem(name)?.includes("不能有"), `${show(name)} 應該被擋下`);
  }
  eq(format.nameProblem("a."), "名稱不能以句點或空白結尾");
  eq(format.nameProblem("a "), "名稱不能以句點或空白結尾");
});

test("nameProblem：Windows 保留的裝置名稱（跟服務同一份清單）", () => {
  for (const name of ["CON", "con.txt", "Con .txt", "nul", "PRN.log", "AUX", "COM0", "COM1", "lpt9.log", "COM¹", "LPT³", "CONIN$", "conout$.txt", "CLOCK$"]) {
    ok(format.nameProblem(name)?.includes("保留"), `${show(name)} 應該被擋下`);
  }
});

test("normalizeName：拆開的寫法（NFD）轉成 NFC", () => {
  eq(format.normalizeName("café.txt"), "café.txt");
  eq(format.normalizeName("が"), "が");
  eq(format.normalizeName("報告.txt"), "報告.txt");
});

// ---------------------------------------------------------------- listing.js

const ENTRIES = [
  { type: "file", name: "file10.txt", size: 10, mtime: "2026-12-01T00:00:00Z" },
  { type: "file", name: "file2.txt", size: 300, mtime: "2026-12-03T00:00:00Z" },
  { type: "dir", name: "dirB", mtime: "2026-11-01T00:00:00Z" },
  { type: "file", name: "file1.txt", size: 300, mtime: "2026-12-02T00:00:00Z" },
  { type: "dir", name: "dirA", mtime: "2026-11-02T00:00:00Z" },
  { type: "file", name: "B.txt", size: 5, mtime: "2026-12-02T00:00:00Z" },
  { type: "file", name: "a.txt", size: 5, mtime: "2026-12-02T00:00:00Z" },
];
const names = (entries) => entries.map((entry) => entry.name);

test("normalizeSort：不認得的欄位與方向回到預設", () => {
  same(normalizeSort(undefined), { key: "name", dir: 1 });
  same(normalizeSort({ key: "bogus", dir: 5 }), { key: "name", dir: 1 });
  same(normalizeSort({ key: "size", dir: -1 }), { key: "size", dir: -1 });
});

test("sortEntries：資料夾在前，名稱裡的數字照數值排，不分大小寫", () => {
  same(names(sortEntries(ENTRIES, { key: "name", dir: 1 })), ["dirA", "dirB", "a.txt", "B.txt", "file1.txt", "file2.txt", "file10.txt"]);
});

test("sortEntries：反過來排時資料夾仍在前面", () => {
  same(names(sortEntries(ENTRIES, { key: "name", dir: -1 })), ["dirB", "dirA", "file10.txt", "file2.txt", "file1.txt", "B.txt", "a.txt"]);
});

test("sortEntries：照大小、時間排，一樣的照名稱 A→Z（不跟著反過來）", () => {
  same(names(sortEntries(ENTRIES, { key: "size", dir: -1 })), ["dirA", "dirB", "file1.txt", "file2.txt", "file10.txt", "a.txt", "B.txt"]);
  same(names(sortEntries(ENTRIES, { key: "size", dir: 1 })), ["dirA", "dirB", "a.txt", "B.txt", "file10.txt", "file1.txt", "file2.txt"]);
  same(names(sortEntries(ENTRIES, { key: "mtime", dir: -1 })), ["dirA", "dirB", "file2.txt", "a.txt", "B.txt", "file1.txt", "file10.txt"]);
});

test("sortEntries：照類型排（服務算好的類型名稱），資料夾仍在前面，同類型照名稱", () => {
  // 類型名稱跟著 Windows 的語言與裝的程式；這裡用同一種文字，不去測中英文誰排前面（那是 Intl.Collator 的事）。
  const typed = [
    { type: "file", name: "b.pdf", type_name: "PDF Document" },
    { type: "file", name: "a.txt", type_name: "Text Document" },
    { type: "dir", name: "相片", type_name: "資料夾" },
    { type: "file", name: "a.pdf", type_name: "PDF Document" },
  ];
  same(names(sortEntries(typed, { key: "type", dir: 1 })), ["相片", "a.pdf", "b.pdf", "a.txt"]);
  same(names(sortEntries(typed, { key: "type", dir: -1 })), ["相片", "a.txt", "a.pdf", "b.pdf"]);
  eq(typeName({ type: "file", name: "x" }), "檔案", "舊版的服務沒給類型時");
  eq(typeName({ type: "dir", name: "x" }), "資料夾");
  same(toggleSort({ key: "name", dir: 1 }, "type"), { key: "type", dir: 1 }, "類型先 A→Z");
});

test("sortEntries：不改動原本的陣列", () => {
  const before = names(ENTRIES);
  sortEntries(ENTRIES, { key: "size", dir: 1 });
  same(names(ENTRIES), before);
});

test("filterEntries：不分大小寫，NFC 與 NFD 都對得上，空白的條件不過濾", () => {
  const entries = [{ name: "file1.txt" }, { name: "café.txt" }, { name: "café 2.txt" }, { name: "報告.txt" }];
  same(names(filterEntries(entries, "FILE")), ["file1.txt"]);
  same(names(filterEntries(entries, "café")), ["café.txt", "café 2.txt"]);
  same(names(filterEntries(entries, "é")), ["café.txt", "café 2.txt"]);
  same(names(filterEntries(entries, "報")), ["報告.txt"]);
  eq(filterEntries(entries, "  "), entries);
});

test("toggleSort：同一欄反過來；換欄時名稱先 A→Z，時間與大小先看新的、大的", () => {
  same(toggleSort({ key: "name", dir: 1 }, "name"), { key: "name", dir: -1 });
  same(toggleSort({ key: "name", dir: 1 }, "size"), { key: "size", dir: -1 });
  same(toggleSort({ key: "size", dir: -1 }, "name"), { key: "name", dir: 1 });
  same(toggleSort({ key: "mtime", dir: -1 }, "mtime"), { key: "mtime", dir: 1 });
});

// ---------------------------------------------------------------- route.js

test("parseRoute：空的、雲端硬碟、分享、多的斜線", () => {
  same(parseRoute(""), { link: null, space: null, path: "" });
  same(parseRoute("#space=drive&path=%E7%9B%B8%E7%89%87%2F2026"), { link: null, space: "drive", path: "相片/2026" });
  same(parseRoute("#space=s12&path=/a//b/"), { link: null, space: "s12", path: "a/b" });
  same(parseRoute("#path=a"), { link: null, space: null, path: "" }, "沒有空間時不看路徑");
});

test("parseRoute：公開連結優先", () => {
  same(parseRoute("#link=abc&path=x"), { link: "abc", space: "link", path: "x" });
  same(parseRoute("#link=abc&space=drive&path=y"), { link: "abc", space: "link", path: "y" });
});

test("formatRoute：組回網址，parseRoute 讀回來一樣", () => {
  eq(formatRoute({}), "#");
  eq(formatRoute({ path: "a" }), "#", "沒有空間時不放路徑");
  eq(formatRoute({ space: "drive" }), "#space=drive");
  eq(formatRoute({ link: "abc", space: "drive", path: "x" }), "#link=abc&path=x");
  for (const path of ["相片/2026", "a b+c&d#e%f/子", "100% 真的/=?"]) {
    same(parseRoute(formatRoute({ space: "drive", path })), { link: null, space: "drive", path }, path);
    same(parseRoute(formatRoute({ link: "L", path })), { link: "L", space: "link", path }, path);
  }
});

test("shareIdOf、ownerRouteFor：分享的網址（#space=s12）給擁有者時改成雲端硬碟裡的位置", () => {
  same(parseRoute("#space=s12"), { link: null, space: "s12", path: "" }, "阿舍雲管理複製的分享網址");
  eq(shareIdOf("s12"), 12);
  eq(shareIdOf("drive"), null);
  eq(shareIdOf("s0"), null);
  eq(shareIdOf("s12x"), null);
  same(ownerRouteFor({ space: "drive", path: "相片/2026" }, { space: "s12", path: "" }), { space: "drive", path: "相片/2026" });
  same(ownerRouteFor({ space: "drive", path: "相片" }, { space: "s12", path: "夏天" }), { space: "drive", path: "相片/夏天" });
});

test("網址代號：#item=<代號>", () => {
  same(parseRoute("#item=AbC-_123"), { link: null, item: "AbC-_123", space: null, path: "" });
  same(parseRoute("#link=L&item=X"), { link: "L", space: "link", path: "" }, "連結優先");
  eq(formatRoute({ item: "AbC-_123" }), "#item=AbC-_123");
  eq(formatRoute({ item: "X", space: "drive", path: "a" }), "#space=drive&path=a", "有空間時照空間組（畫面裡點來點去）");
  same(parseRoute(formatRoute({ item: "AbC-_123" })), { link: null, item: "AbC-_123", space: null, path: "" });
  ok(sameRoute({ item: "X", space: null }, { item: "X", space: null }), "還沒換成位置的同一個代號");
  ok(!sameRoute({ item: "X", space: null }, { item: "Y", space: "drive", path: "" }), "不同的代號");
  ok(sameRoute({ item: "X", space: "drive", path: "a" }, { space: "drive", path: "a" }), "換好位置後照位置比");
  ok(isItemCode("AbCdEfGhIjKlMnOpQr-_12"), "22 個 base64url 字元");
  for (const bad of ["..", ".", "%2e%2e", "AbCdEfGhIjKlMnOpQr-_1", "AbCdEfGhIjKlMnOpQr-_1/", "AbCdEfGhIjKlMnOpQr-.12", "", null]) {
    ok(!isItemCode(bad), `不是代號：${bad}`);
  }
  same(parseRoute("#item=.."), { link: null, item: "..", space: null, path: "" }, "解析照舊，打開前才擋");
});

test("sameRoute", () => {
  ok(sameRoute({ space: "drive", path: "" }, { link: null, space: "drive", path: "" }), "同一個位置");
  ok(!sameRoute({ space: "drive", path: "a" }, { space: "drive", path: "b" }), "不同的路徑");
  ok(!sameRoute({ space: "drive" }, { space: "s1" }), "不同的空間");
  ok(sameRoute(null, {}), "都是空的");
});

// ---------------------------------------------------------------- offline.js

const schedule = (...windows) => ({ windows: windows.map(([start, end]) => ({ start: start.toISOString(), end: end.toISOString() })) });

test("upcomingWindows：拿掉已經結束的與壞掉的，照開始時間排", () => {
  const result = upcomingWindows(
    { windows: [{ start: at(12, 5, 9).toISOString(), end: at(12, 6).toISOString() }, { start: "壞掉", end: "壞掉" }, { start: at(12, 3, 9).toISOString(), end: at(12, 4).toISOString() }, { start: at(12, 4, 9).toISOString(), end: at(12, 5).toISOString() }] },
    NOW,
  );
  same(result.map((window) => window.start.getTime()), [at(12, 4, 9).getTime(), at(12, 5, 9).getTime()]);
  same(upcomingWindows(null, NOW), []);
});

test("nextDelay：沒有時段時照 15 秒、30 秒、1 分、2 分、之後每 5 分鐘", () => {
  same([0, 1, 2, 3, 4, 10].map((attempt) => nextDelay(attempt, null, NOW)), [15_000, 30_000, 60_000, 120_000, 300_000, 300_000]);
  eq(RETRY_DELAYS.length, 5);
});

test("nextDelay：下一個時段比退避的時間早開始時，開始後 45 秒試一次", () => {
  const now = at(12, 4, 8, 58);
  const soon = schedule([at(12, 4, 9), at(12, 5)]);
  eq(nextDelay(4, soon, now), 2 * 60_000 + AFTER_WINDOW_START);
  eq(nextDelay(0, soon, now), 15_000, "退避比較短時照退避");
  const verySoon = schedule([new Date(now.getTime() + 10_000), at(12, 5)]);
  eq(nextDelay(2, verySoon, now), 10_000 + AFTER_WINDOW_START);
});

test("nextDelay：已經在時段裡時看的是下一個時段", () => {
  const inside = schedule([at(12, 4, 9), at(12, 5)], [at(12, 5, 9), at(12, 6)]);
  eq(nextDelay(4, inside, NOW), 300_000);
});

test("describeSchedule：在時段裡、在時段前、沒有時段", () => {
  const windows = schedule([at(12, 4, 9), at(12, 5)], [at(12, 5, 9), at(12, 6)]);
  const inside = describeSchedule(windows, NOW);
  eq(inside.expected, true);
  eq(inside.current.start.getTime(), at(12, 4, 9).getTime());
  eq(inside.next.start.getTime(), at(12, 5, 9).getTime());
  const before = describeSchedule(windows, at(12, 4, 8));
  eq(before.expected, false);
  eq(before.current, null);
  eq(before.next.start.getTime(), at(12, 4, 9).getTime());
  same(describeSchedule({ windows: [] }, NOW), { expected: false, current: null, next: null, windows: [] });
});

// ---------------------------------------------------------------- preview.js

test("decodeText：UTF-8（含 BOM）、Big5、UTF-16 LE/BE", () => {
  eq(decodeText(new TextEncoder().encode("你好 abc")), "你好 abc");
  eq(decodeText(Uint8Array.of(0xef, 0xbb, 0xbf, 0x68, 0x69)), "hi", "UTF-8 的 BOM 拿掉");
  eq(decodeText(Uint8Array.of(0xa7, 0x41, 0xa6, 0x6e)), "你好", "Big5");
  eq(decodeText(Uint8Array.of(0xff, 0xfe, 0x60, 0x4f, 0x7d, 0x59)), "你好", "UTF-16LE");
  eq(decodeText(Uint8Array.of(0xfe, 0xff, 0x4f, 0x60, 0x59, 0x7d)), "你好", "UTF-16BE");
});

test("decodeText：都不合法時照樣顯示（用替代字元），不丟例外", () => {
  eq(decodeText(Uint8Array.of(0x80, 0x80)), "��");
  eq(decodeText(new Uint8Array(0)), "");
});

test("kindIcon", () => {
  eq(kindIcon("image"), "image");
  eq(kindIcon("pdf"), "pdf");
  eq(kindIcon("zip"), "file");
});

// ---------------------------------------------------------------- dom.js

test("h：屬性、class、文字、dataset；true 只放名稱，false／null 不放", () => {
  const element = h("a", { href: "x", class: "c", text: "t", dataset: { k: "v" }, hidden: true, title: null, disabled: false, "aria-label": undefined });
  eq(element.tagName, "A");
  eq(element.getAttribute("href"), "x");
  eq(element.className, "c");
  eq(element.textContent, "t");
  eq(element.dataset.k, "v");
  eq(element.getAttribute("hidden"), "");
  ok(!element.hasAttribute("title") && !element.hasAttribute("disabled") && !element.hasAttribute("aria-label"), "不該有 title、disabled、aria-label");
});

test("h：別人取的名稱只當文字，不會變成網頁元素", () => {
  const element = h("p", { text: '<img src=x onerror="alert(1)">' }, "<b>粗體</b>");
  eq(element.children.length, 0);
  eq(element.textContent, '<img src=x onerror="alert(1)"><b>粗體</b>');
});

test("h：事件只接受函式，字串會被拒絕", () => {
  let error = null;
  try {
    h("button", { onclick: "alert(1)" });
  } catch (caught) {
    error = caught;
  }
  ok(error instanceof TypeError, "字串的 onclick 應該丟 TypeError");
  let clicked = 0;
  h("button", { onclick: () => (clicked += 1) }).click();
  eq(clicked, 1);
});

test("appendChildren：攤平陣列，略過 null／false／undefined，0 照樣顯示", () => {
  const element = appendChildren(h("div"), ["a", null, [h("span"), false, [undefined, 0]]]);
  eq(element.childNodes.length, 3);
  eq(element.textContent, "a0");
  eq(element.querySelector("span") !== null, true);
});

test("icon、button、clear", () => {
  const svg = icon("folder", "type-dir");
  eq(svg.getAttribute("class"), "icon type-dir");
  eq(svg.getAttribute("aria-hidden"), "true");
  eq(svg.querySelector("use").getAttribute("href"), "#i-folder");
  const iconOnly = button({ icon: "close", label: "關閉" });
  eq(iconOnly.getAttribute("aria-label"), "關閉");
  eq(iconOnly.getAttribute("title"), "關閉");
  eq(iconOnly.querySelector("span"), null);
  const withText = button({ text: "上傳", kind: "primary", type: "submit" });
  ok(!withText.hasAttribute("aria-label") && !withText.hasAttribute("title"), "有文字的按鈕不需要 aria-label、title");
  eq(withText.className, "btn primary");
  eq(withText.type, "submit");
  eq(withText.textContent, "上傳");
  const box = h("div", {}, "a", h("span"));
  eq(clear(box), box);
  eq(box.childNodes.length, 0);
});

// ---------------------------------------------------------------- store.js

test("store：存、讀、刪；壞掉的內容當成沒有（只用測試自己的鍵）", () => {
  const key = "__selftest__";
  try {
    eq(store.load(key, "沒有"), "沒有");
    store.save(key, { a: [1, "二"] });
    same(store.load(key), { a: [1, "二"] });
    localStorage.setItem(`arthurDrive.${key}`, "{壞掉");
    eq(store.load(key, "沒有"), "沒有");
    store.remove(key);
    eq(store.load(key), null);
  } finally {
    localStorage.removeItem(`arthurDrive.${key}`);
  }
});

// ---------------------------------------------------------------- api.js

test("spaceUrl：路徑裡的「..」不會讓瀏覽器把請求收到別的端點", () => {
  for (const path of ["..", "../..", "../../../auth/login", "a/../../..", "./.", "%2e%2e/%2e%2e"]) {
    const url = new URL(api.apiUrl(api.spaceUrl("drive", "entries", path)));
    ok(url.pathname.startsWith("/web/v1/spaces/drive/entries"), `${path} 收成了 ${url.pathname}`);
  }
});

test("spaceUrl：每一段各自編碼，根目錄不加結尾的斜線", () => {
  eq(api.spaceUrl("drive", "entries"), "/web/v1/spaces/drive/entries");
  eq(api.spaceUrl("drive", "entries", "/"), "/web/v1/spaces/drive/entries");
  eq(api.spaceUrl("drive", "content", "相片/a b.jpg"), "/web/v1/spaces/drive/content/%E7%9B%B8%E7%89%87/a%20b.jpg");
  eq(api.spaceUrl("s 1", "entries", "x"), "/web/v1/spaces/s%201/entries/x");
});

test("parseRetryAfter：秒數；日期格式與亂寫的當成沒有", () => {
  eq(api.parseRetryAfter("30"), 30);
  eq(api.parseRetryAfter("0"), 0);
  eq(api.parseRetryAfter("-1"), null);
  eq(api.parseRetryAfter(null), null);
  eq(api.parseRetryAfter("abc"), null);
  eq(api.parseRetryAfter("Wed, 21 Oct 2026 07:28:00 GMT"), null);
});

test("describeError、isBusy：給人看的一句話", () => {
  eq(api.describeError(new api.OfflineError("timeout")), "阿舍雲現在不在線上");
  eq(new api.OfflineError("timeout").message, "阿舍雲沒有回應");
  eq(new api.OfflineError("network").message, "連不到阿舍雲");
  eq(api.describeError(new api.ApiError(429, "rate_limited", "請求太頻繁", 30)), "請求太頻繁（約 30 秒後）");
  eq(api.describeError(new api.ApiError(429, "rate_limited", "請求太頻繁", null)), "請求太頻繁");
  eq(api.describeError(new api.ApiError(403, "forbidden", "沒有權限")), "沒有權限");
  eq(api.describeError(new DOMException("x", "AbortError")), "已取消");
  eq(api.describeError(new Error("別的錯誤")), "別的錯誤");
  eq(api.describeError("字串"), "字串");
  ok(api.isBusy(new api.ApiError(429, "rate_limited", "")), "429 是忙碌");
  ok(api.isBusy(new api.ApiError(503, "busy", "")), "busy 是忙碌");
  ok(!api.isBusy(new api.ApiError(503, "unavailable", "")), "其他 503 不是");
  ok(!api.isBusy(new api.OfflineError("network")), "離線不是忙碌");
});

test("authHeaders：自己的登入只帶憑證；經由連結帶連結，不公開的連結登入後再加憑證", () => {
  try {
    api.useToken("t");
    same(api.authHeaders(), { Authorization: "Bearer t" });
    api.useLink("c");
    same(api.authHeaders(), { "X-Arthur-Link": "c" }, "公開連結不用登入");
    api.useLink("c", "t2");
    same(api.authHeaders(), { "X-Arthur-Link": "c", Authorization: "Bearer t2" }, "不公開的連結：兩個都帶");
    api.setToken("t3");
    eq(api.currentLink(), "c", "重新登入只換憑證，經由的連結不變");
    same(api.authHeaders(), { "X-Arthur-Link": "c", Authorization: "Bearer t3" });
    api.useToken(null);
    same(api.authHeaders(), {});
    eq(api.currentLink(), null);
  } finally {
    api.useToken(null);
  }
});

test("toError：服務的 {error, message}、Retry-After；不是 JSON 時寫狀態碼", async () => {
  const quota = await api.toError(jsonResponse(507, { error: "quota_full", message: "阿舍雲空間已滿" }, { "Retry-After": "60" }));
  ok(quota instanceof api.ApiError, "應該是 ApiError");
  same([quota.status, quota.code, quota.message, quota.retryAfter], [507, "quota_full", "阿舍雲空間已滿", 60]);
  const html = await api.toError(new Response("<html>壞掉</html>", { status: 502 }));
  same([html.status, html.code, html.message, html.retryAfter], [502, "http_502", "阿舍雲回應了錯誤（502）", null]);
});

test("request：不帶 cookie、不送 Referer、不用快取；JSON 照樣送出", async () => {
  const fake = fakeFetch(() => jsonResponse(200, { ok: true }));
  try {
    api.useToken("t");
    same(await api.request("POST", "/web/v1/x", { json: { a: "一" } }), { ok: true });
    const { url, init } = fake.calls[0];
    eq(url, api.apiUrl("/web/v1/x"));
    eq(init.method, "POST");
    same([init.credentials, init.referrerPolicy, init.mode, init.cache], ["omit", "no-referrer", "cors", "no-store"]);
    eq(init.headers.Authorization, "Bearer t");
    eq(init.headers["Content-Type"], "application/json");
    eq(init.body, JSON.stringify({ a: "一" }));
  } finally {
    fake.restore();
  }
});

test("request：204 回 null；服務的錯誤丟 ApiError（訊息是服務寫的）", async () => {
  const fake = fakeFetch((url) => (url.endsWith("/empty") ? new Response(null, { status: 204 }) : jsonResponse(404, { error: "not_found", message: "找不到這個檔案" })));
  try {
    eq(await api.request("DELETE", "/web/v1/empty"), null);
    await rejects(api.request("GET", "/web/v1/missing"), (error) => {
      ok(error instanceof api.ApiError, "應該是 ApiError");
      same([error.status, error.code, error.message], [404, "not_found", "找不到這個檔案"]);
    }, "404");
  } finally {
    fake.restore();
  }
});

test("request：401 時重新登入一次，用新的憑證重送同一個請求", async () => {
  const fake = fakeFetch((url, init) => (init.headers.Authorization === "Bearer old" ? jsonResponse(401, { error: "unauthorized", message: "登入已失效" }) : jsonResponse(200, { ok: true })));
  let asked = 0;
  try {
    api.useToken("old");
    api.setReauthenticate(async () => {
      asked += 1;
      api.useToken("new");
    });
    same(await api.request("PUT", "/web/v1/x", { json: { a: 1 } }), { ok: true });
    eq(asked, 1);
    same(fake.calls.map((call) => call.init.headers.Authorization), ["Bearer old", "Bearer new"]);
    same(fake.calls.map((call) => [call.init.method, call.url, call.init.body]), [["PUT", api.apiUrl("/web/v1/x"), '{"a":1}'], ["PUT", api.apiUrl("/web/v1/x"), '{"a":1}']]);
  } finally {
    fake.restore();
  }
});

test("request：重新登入後還是 401 就放棄，不會一直問", async () => {
  const fake = fakeFetch(() => jsonResponse(401, { error: "unauthorized", message: "登入已失效" }));
  let asked = 0;
  try {
    api.useToken("old");
    api.setReauthenticate(async () => {
      asked += 1;
      api.useToken("new");
    });
    await rejects(api.request("GET", "/web/v1/x"), (error) => eq(error.status, 401), "一直 401");
    eq(asked, 1);
    eq(fake.calls.length, 2);
  } finally {
    fake.restore();
  }
});

test("request：沒帶登入憑證（沒登入、公開連結、登入本身）被回 401 時不跳出重新登入", async () => {
  const fake = fakeFetch(() => jsonResponse(401, { error: "unauthorized", message: "不行" }));
  let asked = 0;
  try {
    api.setReauthenticate(async () => {
      asked += 1;
    });
    api.useLink("code");
    await rejects(api.request("GET", "/web/v1/link"), (error) => eq(error.status, 401), "公開連結");
    api.useToken(null);
    await rejects(api.request("GET", "/web/v1/me"), (error) => eq(error.status, 401), "沒登入");
    api.useToken("t");
    await rejects(api.request("POST", "/web/v1/auth/login", { auth: false, json: {} }), (error) => eq(error.status, 401), "登入");
    await rejects(api.request("GET", "/web/v1/x", { retryOn401: false }), (error) => eq(error.status, 401), "retryOn401: false");
    eq(asked, 0);
  } finally {
    fake.restore();
  }
});

test("request：標頭在送出的當下就決定好（登出時先送出、再清掉憑證，帶的仍是舊的）", async () => {
  const fake = fakeFetch(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
    return new Response(null, { status: 204 });
  });
  try {
    api.useToken("old");
    const pending = api.request("POST", "/web/v1/auth/logout");
    api.useToken(null);
    await pending;
    eq(fake.calls[0].init.headers.Authorization, "Bearer old");
  } finally {
    fake.restore();
  }
});

test("request：連不到是 OfflineError(network)、太久沒回應是 OfflineError(timeout)", async () => {
  let fake = fakeFetch(() => Promise.reject(new TypeError("Failed to fetch")));
  try {
    await rejects(api.request("GET", "/web/v1/ping"), (error) => {
      ok(error instanceof api.OfflineError, "應該是 OfflineError");
      eq(error.reason, "network");
    }, "連不到");
  } finally {
    fake.restore();
  }
  fake = fakeFetch((url, init) => new Promise((resolve, reject) => init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))));
  try {
    await rejects(api.request("GET", "/web/v1/ping", { timeout: 30 }), (error) => {
      ok(error instanceof api.OfflineError, "應該是 OfflineError");
      eq(error.reason, "timeout");
    }, "逾時");
  } finally {
    fake.restore();
  }
});

test("request：呼叫的人自己取消時是 AbortError，不是離線", async () => {
  const fake = fakeFetch((url, init) => new Promise((resolve, reject) => init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))));
  try {
    const controller = new AbortController();
    const pending = api.request("GET", "/web/v1/x", { signal: controller.signal, timeout: 5000 });
    controller.abort();
    await rejects(pending, (error) => {
      eq(error.name, "AbortError");
      ok(!(error instanceof api.OfflineError), "不該是 OfflineError");
    }, "取消");
    const already = new AbortController();
    already.abort();
    await rejects(api.request("GET", "/web/v1/x", { signal: already.signal }), (error) => eq(error.name, "AbortError"), "已經取消的");
    eq(fake.calls.length, 1, "已經取消的請求不送出");
  } finally {
    fake.restore();
  }
});

// ---------------------------------------------------------------- upload.js：拖進來的檔案與資料夾

const fakeFile = (name) => new File(["x"], name, { type: "text/plain" });
const fileEntry = (name) => ({ name, isFile: true, isDirectory: false, file: (resolve) => setTimeout(() => resolve(fakeFile(name)), 0) });
/** 假的資料夾：readEntries 一次只給 batch 個（Chrome 一次最多 100 個），要讀到空的為止。 */
const dirEntry = (name, children, batch = 2) => ({
  name,
  isFile: false,
  isDirectory: true,
  createReader() {
    let offset = 0;
    return {
      readEntries(resolve) {
        const part = children.slice(offset, offset + batch);
        offset += part.length;
        setTimeout(() => resolve(part), 0);
      },
    };
  },
});

test("readDrop：資料夾展開成相對路徑，空的資料夾也記下來，分批讀到完", async () => {
  const transfer = {
    items: [
      { kind: "file", webkitGetAsEntry: () => dirEntry("相簿", [fileEntry("a.jpg"), fileEntry("b.jpg"), dirEntry("空的", []), dirEntry("子", [fileEntry("c.jpg")]), fileEntry("d.jpg")]) },
      { kind: "string", webkitGetAsEntry: () => null },
      { kind: "file", webkitGetAsEntry: () => fileEntry("單獨.txt") },
    ],
    files: [],
  };
  const result = await readDrop(transfer);
  same(result.files.map((item) => item.rel), ["相簿/a.jpg", "相簿/b.jpg", "相簿/子/c.jpg", "相簿/d.jpg", "單獨.txt"]);
  ok(result.files.every((item) => item.file instanceof File), "每一項都要有 File");
  same(result.dirs, ["相簿", "相簿/空的", "相簿/子"]);
  eq(result.hasDirs, true);
});

test("readDrop：瀏覽器不支援資料夾時用 files", async () => {
  const transfer = { items: [{ kind: "file" }, { kind: "file" }], files: [fakeFile("a.txt"), fakeFile("b.txt")] };
  const result = await readDrop(transfer);
  same(result.files.map((item) => item.rel), ["a.txt", "b.txt"]);
  same(result.dirs, []);
  eq(result.hasDirs, false);
});

test("readFolderInput：用 webkitRelativePath，沒有時用檔名", () => {
  const withPath = fakeFile("b.txt");
  Object.defineProperty(withPath, "webkitRelativePath", { value: "上傳/子/b.txt" });
  const result = readFolderInput([withPath, fakeFile("c.txt")]);
  same(result.map((item) => item.rel), ["上傳/子/b.txt", "c.txt"]);
  eq(result[0].file, withPath);
});

// ---------------------------------------------------------------- browser.js：資料夾的畫面

function folderContext(main, role) {
  return {
    main,
    mode: () => "link",
    spaces: () => [{ id: "link", name: "文件", kind: "dir", role: role() }],
    linkCode: () => "code",
    navigate: () => {},
    hrefFor: formatRoute,
    onOffline: () => {},
    reboot: () => {},
  };
}

test("資料夾的標題列：每個人都有全選的勾選框（選了可以下載），不會多出別的字；刪除只有可以編輯的人有", async () => {
  const main = h("main");
  let role = "viewer";
  initBrowser(folderContext(main, () => role));
  const fake = fakeFetch(() => jsonResponse(200, { type: "dir", role, mtime: null, entries: [{ name: "a.txt", type: "file", size: 1, mtime: null, preview: "text" }] }));
  // 每一格寫成欄位的 class；不是元素的（例如多出來的文字）照內容寫出來，這樣失敗時看得到多了什麼。
  const cells = () => [...main.querySelector(".list-head").childNodes].map((node) => (node instanceof Element ? node.classList[1] : `文字「${node.textContent}」`));
  const barButtons = () => [...main.querySelectorAll(".select-bar button")].map((node) => node.textContent || node.getAttribute("aria-label"));
  try {
    await openFolder("link", "");
    same(cells(), ["col-check", "col-name", "col-type", "col-mtime", "col-size", "col-more"], "只能檢視");
    eq(main.querySelectorAll(".rows input[type=checkbox]").length, 1, "只能檢視時每一列也有勾選框");
    same(barButtons(), ["全選", "下載", "取消選取"], "只能檢視：沒有刪除");
    role = "editor";
    await openFolder("link", "子資料夾");
    same(cells(), ["col-check", "col-name", "col-type", "col-mtime", "col-size", "col-more"], "可以編輯");
    same(barButtons(), ["全選", "下載", "刪除", "取消選取"], "可以編輯");
  } finally {
    forgetFolder();
    fake.restore();
  }
});

test("右鍵：在一列上按右鍵打開跟 ⋮ 一樣的選單，開在滑鼠的位置；Shift＋右鍵照樣是瀏覽器的選單", async () => {
  const main = h("main");
  initBrowser(folderContext(main, () => "editor"));
  const fake = fakeFetch(() => jsonResponse(200, { type: "dir", role: "editor", mtime: null, entries: [{ name: "a.txt", type: "file", size: 1, mtime: null, preview: "text" }] }));
  const menuItems = () => [...document.querySelectorAll(".menu .menu-item")].map((node) => node.textContent);
  const close = () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  try {
    await openFolder("link", "");
    const row = main.querySelector("li.row");
    row.querySelector(".row-more").click();
    const fromMore = menuItems();
    ok(fromMore.length > 0, "⋮ 有選單");
    close();
    const fine = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
    const shifted = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 30, clientY: 40, shiftKey: true });
    row.dispatchEvent(shifted);
    ok(!shifted.defaultPrevented && !document.querySelector(".menu"), "Shift＋右鍵不攔");
    const right = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 30, clientY: 40 });
    row.dispatchEvent(right);
    if (fine) {
      ok(right.defaultPrevented, "有滑鼠的裝置：攔下瀏覽器的選單");
      same(menuItems(), fromMore, "跟 ⋮ 一樣");
      eq(document.querySelector(".menu").style.left, `${30 + window.scrollX}px`, "開在滑鼠的位置");
    } else {
      ok(!right.defaultPrevented, "沒有滑鼠的裝置不攔");
    }
  } finally {
    close();
    forgetFolder();
    fake.restore();
  }
});

test("大圖示：切換後記住，圖片的格子先放類型圖示等縮圖；往回切是清單", async () => {
  const main = h("main");
  initBrowser(folderContext(main, () => "viewer"));
  store.save("layout", "list");
  const fake = fakeFetch(() =>
    jsonResponse(200, {
      type: "dir",
      role: "viewer",
      mtime: null,
      entries: [
        { name: "相片.jpg", type: "file", size: 10, mtime: null, preview: "image" },
        { name: "資料夾", type: "dir", mtime: null },
      ],
    }),
  );
  try {
    await openFolder("link", "");
    const toggle = () => main.querySelector("button[aria-label='大圖示'], button[aria-label='清單']");
    eq(toggle().getAttribute("aria-label"), "大圖示");
    toggle().click();
    ok(main.querySelector(".list").classList.contains("grid"), "換成大圖示");
    eq(main.querySelectorAll(".thumb").length, 2, "每一格都有圖示區");
    eq(main.querySelectorAll(".thumb .icon").length, 2, "縮圖還沒載（不在畫面上）時是類型圖示");
    eq(store.load("layout"), "grid", "記在瀏覽器裡");
    toggle().click();
    ok(!main.querySelector(".list").classList.contains("grid"), "換回清單");
    eq(main.querySelectorAll(".thumb").length, 0);
  } finally {
    store.save("layout", "list");
    forgetFolder();
    fake.restore();
  }
});

test("資料夾的選單有「下載」：打包那一個資料夾（上一層＋名稱），檔案的選單照舊直接下載", async () => {
  const main = h("main");
  initBrowser(folderContext(main, () => "viewer"));
  const fake = fakeFetch((url, init) => {
    if (url.endsWith("/archives") && init.method === "POST") return jsonResponse(202, { id: "f1" });
    if (url.endsWith("/archives/f1")) return jsonResponse(200, { state: "ready", done: 1, total: 1 });
    if (url.endsWith("/archives/f1/ticket")) return jsonResponse(200, { url: "/web/v1/download/zip1", expires_in: 60 });
    return jsonResponse(200, { type: "dir", role: "viewer", mtime: null, entries: [{ name: "照片", type: "dir", mtime: null }] });
  });
  const opened = [];
  useDownloadOpener((src) => opened.push(src));
  try {
    await openFolder("link", "旅行");
    main.querySelector("li.row .row-more").click();
    const item = [...document.querySelectorAll(".menu .menu-item")].find((node) => node.textContent === "下載");
    ok(item, "資料夾的選單有「下載」");
    item.click();
    for (let waited = 0; waited < 50 && !opened.length; waited += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const start = fake.calls.find((call) => call.url.endsWith("/archives"));
    same(JSON.parse(start.init.body), { base: "旅行", names: ["照片"] }, "打包那一個資料夾");
    eq(opened.length, 1, "開始下載");
  } finally {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    useDownloadOpener();
    forgetFolder();
    fake.restore();
  }
});

test("批次下載：選兩個 → 打包 → 等好了 → 換票，用 iframe 下載", async () => {
  const main = h("main");
  initBrowser(folderContext(main, () => "viewer"));
  let polls = 0;
  const fake = fakeFetch((url, init) => {
    if (url.endsWith("/archives") && init.method === "POST") return jsonResponse(202, { id: "abc" });
    if (url.endsWith("/archives/abc")) {
      polls += 1;
      return jsonResponse(200, polls < 2 ? { state: "building", done: 5, total: 10 } : { state: "ready", done: 10, total: 10 });
    }
    if (url.endsWith("/archives/abc/ticket")) return jsonResponse(200, { url: "/web/v1/download/xyz", expires_in: 60 });
    return jsonResponse(200, {
      type: "dir",
      role: "viewer",
      mtime: null,
      entries: [
        { name: "a.txt", type: "file", size: 1, mtime: null, preview: "text" },
        { name: "b", type: "dir", mtime: null },
      ],
    });
  });
  const opened = [];
  useDownloadOpener((src) => opened.push(src));
  try {
    await openFolder("link", "旅行");
    for (const box of main.querySelectorAll(".rows input[type=checkbox]")) box.click();
    const downloadButton = [...main.querySelectorAll(".select-bar button")].find((node) => node.textContent === "下載");
    downloadButton.click();
    for (let waited = 0; waited < 50 && !opened.length; waited += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const start = fake.calls.find((call) => call.url.endsWith("/archives"));
    same(JSON.parse(start.init.body), { base: "旅行", names: ["a.txt", "b"] }, "照資料夾與名稱打包");
    eq(opened.length, 1, "開始下載");
    ok(opened[0].endsWith("/web/v1/download/xyz"), opened[0]);
  } finally {
    useDownloadOpener();
    forgetFolder();
    fake.restore();
  }
});

test("批次下載太大：說出上限與這次選的大小", () => {
  const error = new api.ApiError(413, "archive_too_large", "太大", null, { limit: 2 * 1024 ** 3, size: 3 * 1024 ** 3 });
  const text = archiveTooLarge(error);
  ok(text.includes(format.formatBytes(2 * 1024 ** 3)) && text.includes(format.formatBytes(3 * 1024 ** 3)), text);
  ok(archiveTooLarge(new api.ApiError(413, "archive_too_large", "太大")).includes("太大"));
});

test("toError：錯誤回應的其他欄位放進 details", async () => {
  const error = await api.toError(jsonResponse(413, { error: "archive_too_large", message: "太大", limit: 5, size: 9 }));
  eq(error.code, "archive_too_large");
  eq(error.details.limit, 5);
  eq(error.details.size, 9);
});

test("uploadBatch：上傳資料夾才有批次，根是那個資料夾；好幾個資料夾時是目前這一層；只有檔案時沒有", () => {
  const one = uploadBatch("文件", [{ rel: "旅行/a.jpg" }, { rel: "旅行/日本/b.jpg" }]);
  eq(one.root, "文件/旅行");
  ok(/^[0-9a-f-]{36}$/.test(one.id), "UUID");
  eq(uploadBatch("文件", [{ rel: "旅行/a.jpg" }, { rel: "工作/b.txt" }]).root, "文件");
  eq(uploadBatch("", [{ rel: "旅行/a.jpg" }, { rel: "c.txt" }]).root, "");
  eq(uploadBatch("文件", [{ rel: "a.jpg" }, { rel: "b.jpg" }]), null);
  eq(uploadBatch("", [{ rel: "Cafe\u0301/a.jpg" }]).root, "Caf\u00e9", "跟檔案路徑一樣轉成 NFC");
});

// ---------------------------------------------------------------- upload.js：換了身分

test("上傳：排好的檔案送到一半換了身分（另一條連結），剩下的不送出、也不能用新的身分重試", async () => {
  const panel = h("div");
  let who = "link:X";
  initUploads({ panel, identity: () => who });
  const OriginalXhr = window.XMLHttpRequest;
  let xhrCount = 0;
  window.XMLHttpRequest = class {
    constructor() {
      xhrCount += 1;
      throw new Error("不該送出檔案內容");
    }
  };
  // 第一個檔案問「能不能收」的時候，使用者在同一個分頁打開了另一條連結
  const fake = fakeFetch(() => {
    who = "link:Y";
    return jsonResponse(200, { exists: false });
  });
  try {
    const file = (name) => new File(["x"], name);
    enqueueUploads("link", [
      { file: file("a.txt"), path: "a.txt" },
      { file: file("b.txt"), path: "b.txt" },
    ]);
    for (let i = 0; i < 100 && !panel.textContent.includes("2 個沒有傳"); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    ok(panel.textContent.includes("2 個沒有傳"), `面板：${panel.textContent}`);
    ok(panel.textContent.includes("換了身分"), "要說明是換了身分");
    eq(fake.calls.length, 1, "第二個檔案連「能不能收」都不問");
    eq(xhrCount, 0, "內容一個都不送");
    eq(panel.querySelectorAll("button[aria-label^='重試']").length, 0, "用新的身分不能重試");
    who = "link:X";
    forgetUploads(); // 換回原本的身分後才看得到重試；這裡直接清掉
  } finally {
    window.XMLHttpRequest = OriginalXhr;
    fake.restore();
    forgetUploads();
  }
});

// ---------------------------------------------------------------- 執行

async function runAll() {
  const list = document.getElementById("results");
  const summary = document.getElementById("summary");
  const failures = [];
  let passed = 0;
  for (const { name, fn } of tests) {
    const item = h("li", {}, h("span", { text: name }));
    try {
      await fn();
      passed += 1;
      item.className = "pass";
    } catch (error) {
      failures.push({ name, message: error?.message || String(error) });
      item.className = "fail";
      item.append(h("span", { class: "why", text: error?.stack || String(error) }));
    }
    list.append(item);
  }
  const failed = failures.length;
  summary.textContent = failed ? `${failed} 項失敗，${passed} 項通過` : `全部通過（${passed} 項）`;
  summary.className = failed ? "fail" : "pass";
  document.title = `${failed ? "✗" : "✓"} 阿舍雲網頁的單元測試`;
  window.testResults = { passed, failed, failures };
}

runAll();
