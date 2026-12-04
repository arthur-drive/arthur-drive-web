// 阿舍雲公開入口的網址：阿舍雲管理「檢查」頁顯示的 Tailscale Funnel 網址，
// 例如 "https://my-drive.tail1234.ts.net"（最後不要加斜線）。
//
// 空的時候網頁只會顯示「還沒設定」。改了這裡，index.html 裡 Content-Security-Policy 的
// connect-src 與 frame-src 也要改成同一個網址（只允許這一個主機：網頁被注入時資料送不到別的地方），
// 否則瀏覽器會擋下連線。
export const API_BASE = "https://arthur-drive.tail8461b4.ts.net";
