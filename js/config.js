// 阿舍雲公開入口的網址：阿舍雲管理「檢查」頁顯示的 Tailscale Funnel 網址，
// 例如 "https://my-drive.tail1234.ts.net"（最後不要加斜線）。
//
// 空的時候網頁只會顯示「還沒設定」。不是 *.ts.net 的網址（例如自己的網域），
// index.html 裡 Content-Security-Policy 的 connect-src 與 frame-src 也要加上那個網址，
// 否則瀏覽器會擋下連線。
export const API_BASE = "https://arthur-drive.tail8461b4.ts.net";
