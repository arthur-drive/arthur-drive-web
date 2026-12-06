// 文字格式與路徑的小工具。都是純函式，不碰畫面與網路（tests/ 直接測它們）。

const WEEKDAYS = "日一二三四五六";
const DAY_MS = 24 * 60 * 60 * 1000;

function pad(number) {
  return String(number).padStart(2, "0");
}

/** 四捨五入到整數，剛好在中間時取偶數（跟 Python 的格式化一樣；JavaScript 的 toFixed、Math.round 是往上）。 */
function roundHalfEven(value) {
  const rounded = Math.round(value);
  return Math.abs(value % 1) === 0.5 && rounded % 2 !== 0 ? rounded - 1 : rounded;
}

/**
 * 檔案大小。寫法跟服務的 rules.format_bytes、阿舍雲管理逐字相同（1024 進位、512 bytes、1280 bytes 是 1.2 KB），
 * 同一個檔案在三個地方看到的數字才對得上。除以 1024 與乘以 10 都沒有誤差，所以「剛好在中間」判斷得準。
 */
export function formatBytes(count) {
  if (typeof count !== "number" || !Number.isFinite(count) || count < 0) return "";
  if (count < 1024) return `${count} bytes`;
  let value = count;
  for (const unit of ["KB", "MB", "GB", "TB"]) {
    value /= 1024;
    if (value < 1024 || unit === "TB") {
      return value < 100 ? `${(roundHalfEven(value * 10) / 10).toFixed(1)} ${unit}` : `${roundHalfEven(value)} ${unit}`;
    }
  }
  return "";
}

/** 精確的位元組數，加千分位：3,456,789,012 位元組。資料夾資訊裡跟 formatBytes 的約略值放在一起。 */
export function formatExactBytes(count) {
  if (typeof count !== "number" || !Number.isFinite(count) || count < 0) return "";
  return `${count.toLocaleString("en-US")} 位元組`;
}

/** 資料夾與檔案的數目：「12 個資料夾、345 個檔案」；是 0 的那一種不寫，兩種都沒有時是「空的」。 */
export function countText({ folders = 0, files = 0 } = {}) {
  const parts = [];
  if (folders > 0) parts.push(`${folders.toLocaleString("en-US")} 個資料夾`);
  if (files > 0) parts.push(`${files.toLocaleString("en-US")} 個檔案`);
  return parts.length ? parts.join("、") : "空的";
}

function toDate(value) {
  if (value === null || value === undefined || value === "") return null; // new Date(null) 是 1970 年，不是「沒有」
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** 修改時間：看的人所在地的時間，2026/12/04 14:30。 */
export function formatTime(value) {
  const date = toDate(value);
  if (!date) return "";
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function formatClock(value) {
  const date = toDate(value);
  return date ? `${pad(date.getHours())}:${pad(date.getMinutes())}` : "";
}

function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** 今天、明天，或 12/6（六）。 */
export function formatDay(value, now = new Date()) {
  const date = toDate(value);
  if (!date) return "";
  const days = Math.round((startOfDay(date) - startOfDay(now)) / DAY_MS);
  if (days === 0) return "今天";
  if (days === 1) return "明天";
  return `${date.getMonth() + 1}/${date.getDate()}（${WEEKDAYS[date.getDay()]}）`;
}

/** 一段上線時段：「今天 09:00–24:00」；跨過午夜好幾個小時的寫出結束的日期。 */
export function formatWindow(window, now = new Date()) {
  const start = toDate(window?.start);
  const end = toDate(window?.end);
  if (!start || !end) return "";
  const sameDay = startOfDay(start).getTime() === startOfDay(end).getTime();
  const endsAtMidnight =
    end.getHours() === 0 && end.getMinutes() === 0 && startOfDay(new Date(end.getTime() - 1)).getTime() === startOfDay(start).getTime();
  let endText;
  if (sameDay) endText = formatClock(end);
  else if (endsAtMidnight) endText = "24:00";
  else endText = `${formatDay(end, now)} ${formatClock(end)}`;
  return `${formatDay(start, now)} ${formatClock(start)}–${endText}`;
}

/** 大約多久之後：「約 30 秒後」、「約 2 分鐘後」。 */
export function formatIn(milliseconds) {
  const seconds = Math.max(1, Math.round(milliseconds / 1000));
  if (seconds < 60) return `約 ${seconds} 秒後`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `約 ${minutes} 分鐘後`;
  const hours = Math.round(minutes / 60);
  return `約 ${hours} 小時後`;
}

// ---------------------------------------------------------------- 路徑

/**
 * 把路徑拆成一段一段。空的段、「.」、「..」都丟掉：阿舍雲的名稱本來就不能是「.」或「..」，
 * 而 encodeURIComponent 不編點，fetch 送出前會把網址裡的「..」往上收，請求就跑到另一個 API
 * （例如網址 #path=../.. 會帶著登入憑證打到別的端點）。
 */
export function splitPath(path) {
  return String(path || "")
    .split("/")
    .filter((segment) => segment !== "" && segment !== "." && segment !== "..");
}

export function joinPath(...parts) {
  return parts.flatMap((part) => splitPath(part)).join("/");
}

export function parentPath(path) {
  return splitPath(path).slice(0, -1).join("/");
}

export function baseName(path) {
  const segments = splitPath(path);
  return segments[segments.length - 1] || "";
}

/** 放進網址的路徑：每一段各自編碼，斜線留著。 */
export function encodePath(path) {
  return splitPath(path).map(encodeURIComponent).join("/");
}

export function extension(name) {
  const dot = String(name).lastIndexOf(".");
  return dot > 0 ? String(name).slice(dot + 1).toLowerCase() : "";
}

/** 選取檔名時不含副檔名的部分（改名時先選這段）。 */
export function stemLength(name) {
  const dot = String(name).lastIndexOf(".");
  return dot > 0 ? dot : String(name).length;
}

// 跟服務的路徑檢查同一套規則（服務照樣會檢查，這裡只是先在對話框裡提醒）。
const INVALID = /[<>:"/\\|?*\u0000-\u001f]/;
const DEVICE_NAMES = new Set(
  ["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$", "CLOCK$"]
    .concat([..."0123456789¹²³"].map((suffix) => `COM${suffix}`))
    .concat([..."0123456789¹²³"].map((suffix) => `LPT${suffix}`)),
);

/** 名稱哪裡不行；可以用就回傳 null。 */
export function nameProblem(name) {
  if (typeof name !== "string" || name.trim() === "") return "名稱不能是空的";
  if (name === "." || name === "..") return "名稱不能是 . 或 ..";
  if (name.length > 255) return "名稱太長，最多 255 個字元";
  if (INVALID.test(name)) return '名稱裡不能有 \\ / : * ? " < > | 這些字元';
  if (/[. ]$/.test(name)) return "名稱不能以句點或空白結尾";
  const stem = name.split(".", 1)[0].replace(/ +$/, "").toUpperCase();
  if (DEVICE_NAMES.has(stem) || DEVICE_NAMES.has(name.toUpperCase())) return `「${name}」是 Windows 保留的名稱，請換一個`;
  return null;
}

/** 名稱一律轉成 NFC：Mac 的檔名常是拆開的寫法（NFD），不轉的話同一個名稱會變成兩個檔案。 */
export function normalizeName(name) {
  return String(name).normalize("NFC");
}
