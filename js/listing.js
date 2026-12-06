// 清單的排序與過濾。純函式，tests/ 直接測。

const collator = new Intl.Collator("zh-Hant-TW", { numeric: true, sensitivity: "base" });

export const SORT_KEYS = ["name", "type", "mtime", "size"];

export function normalizeSort(sort) {
  const key = SORT_KEYS.includes(sort?.key) ? sort.key : "name";
  const dir = sort?.dir === -1 ? -1 : 1;
  return { key, dir };
}

/**
 * 資料夾一律在前面。名稱裡的數字照數值排（2 在 10 前面）。
 * 同樣大小、時間的照名稱 A→Z，不跟著反過來（跟檔案總管一樣）。
 */
export function sortEntries(entries, sort) {
  const { key, dir } = normalizeSort(sort);
  return [...entries].sort((a, b) => {
    if (a.type !== b.type) return a.type === "dir" ? -1 : 1;
    let diff;
    if (key === "size") diff = (a.size ?? 0) - (b.size ?? 0);
    else if (key === "type") diff = collator.compare(typeName(a), typeName(b));
    else if (key === "mtime") diff = Date.parse(a.mtime) - Date.parse(b.mtime);
    else diff = collator.compare(a.name, b.name);
    if (diff) return diff * dir; // NaN（沒有時間）也當成一樣
    return collator.compare(a.name, b.name);
  });
}

/** 類型名稱（服務照 Windows 檔案總管算好的，例如「PDF 文件」）；舊版的服務沒給時用「檔案」「資料夾」。 */
export function typeName(entry) {
  return entry?.type_name || (entry?.type === "dir" ? "資料夾" : "檔案");
}

/** 目前資料夾裡名稱含有這段文字的（不分大小寫、全形半形照原樣）。 */
export function filterEntries(entries, query) {
  const needle = String(query || "").trim().normalize("NFC").toLocaleLowerCase();
  if (!needle) return entries;
  return entries.filter((entry) => String(entry.name).normalize("NFC").toLocaleLowerCase().includes(needle));
}

export function toggleSort(sort, key) {
  const current = normalizeSort(sort);
  if (current.key === key) return { key, dir: -current.dir };
  return { key, dir: key === "name" || key === "type" ? 1 : -1 }; // 時間、大小先看新的、大的
}

/** Shift＋點一下：清單（目前看得到的順序）裡從 from 到 to 的名稱，含兩端。from 不在清單裡時只有 to。 */
export function rangeBetween(names, from, to) {
  const end = names.indexOf(to);
  if (end < 0) return [];
  const start = names.indexOf(from);
  if (start < 0) return [to];
  return names.slice(Math.min(start, end), Math.max(start, end) + 1);
}
