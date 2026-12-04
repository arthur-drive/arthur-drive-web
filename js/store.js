// 存在瀏覽器裡的東西（localStorage）：登入憑證、上次記下的上線時段、排序方式。
//
// 無痕模式或空間滿了的時候 localStorage 會丟例外；這些都只是「記不住」，不影響使用。

const PREFIX = "arthurDrive.";

export const SESSION_KEY = PREFIX + "session";

export function load(key, fallback = null) {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    return raw === null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function save(key, value) {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    // 記不住而已
  }
}

export function remove(key) {
  try {
    localStorage.removeItem(PREFIX + key);
  } catch {
    // 記不住而已
  }
}
