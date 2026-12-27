# 中文

## arthur-drive-web — 阿舍雲網頁

阿舍雲的網頁：放在 GitHub Pages 的靜態檔，用 Google 帳號登入之後瀏覽、上傳、下載、預覽雲端上的檔案，看資料夾資訊（總大小、裡面有幾個資料夾與檔案），往所有子資料夾搜尋名稱，切換清單與大圖示（圖片顯示縮圖），勾選好幾個一起下載（打包成 zip）；可以編輯的人（擁有者，或分享時給了編輯權限的人）另外可以上傳資料夾、建資料夾、改名、移動、刪除，也能一次勾選好幾個一起刪除，路徑最上面一層都叫「阿舍雲端硬碟」（被分享的人在這層看到分享給他的項目），拿到公開連結的人不用登入就能看與下載，拿到不公開連結的人用任何 Google 帳號登入後照連結的權限檢視或編輯（擁有者把資料夾的不公開連結設成「編輯」時，可以做的跟可以編輯的人一樣，清單上方會寫出資料夾的上限與已經用了多少）。資料全部向阿舍雲服務的公開入口（Tailscale Funnel）要。這份文件分成兩個獨立的部分，請依需求閱讀：

- **[專案報告](#專案報告)**：為什麼放在 GitHub Pages、登入怎麼做、離線與上傳下載的設計、安全上的取捨，以及已知限制。
- **[架設 SOP](#架設-sop)**：設定公開入口的網址、在自己電腦上測試、跑測試、放上 GitHub Pages。

這兩部分刻意分開，不要交叉閱讀；報告是背景知識，SOP 是操作手冊。

---

## 專案報告

### 這是什麼

原生 JavaScript（ES module）寫的單頁網頁，沒有打包工具、沒有任何第三方套件，只用瀏覽器內建的功能，加上 Google 的登入元件（Google Identity Services）。手機瀏覽器也能用。

### 系統架構

```
arthur-drive/                外層，本身不部署
├─ arthur-drive-host/        阿舍雲服務：公開入口 /web/v1 給這個網頁用
├─ arthur-drive-manager/     阿舍雲管理：分享、連結、網頁設定都在這裡給
├─ arthur-drive-web/         ← 這個 repo
└─ arthur-drive-client/      給程式 import 的用戶端模組
```

```
瀏覽器 ── 網頁（https://<帳號>.github.io/…，只有靜態檔）
   │  fetch：Authorization: Bearer <登入憑證>，或連結的 X-Arthur-Link（不公開的連結兩個都帶）
   ▼
https://<host 的名稱>.<tailnet>.ts.net（Tailscale Funnel）─▶ 阿舍雲服務的公開入口（127.0.0.1:47422）
```

### 為什麼放在 GitHub Pages，資料另外向服務要

- **host 睡著時頁面照樣打得開。** 網頁如果由服務自己提供，host 一睡著，訪客看到的就是瀏覽器的錯誤頁；放在 GitHub Pages 上，頁面一定打得開，連不到服務時照實顯示「阿舍雲現在不在線上」與平常的上線時段。
- **Google 登入需要 HTTPS 的固定來源。** OAuth 用戶端的「已授權的 JavaScript 來源」必須是 HTTPS（只有 localhost 例外），而且要事先登記；GitHub Pages 的網址正好符合。
- **下載的檔案不在網頁的來源上打開。** 下載時瀏覽器直接從 ts.net 拿檔案（服務一律回 `attachment`、`nosniff`、`Content-Security-Policy: sandbox`），惡意的檔案就算被打開，也碰不到網頁的登入狀態。預覽則是網頁把內容讀成 `blob:` 網址顯示，屬於 github.io 的來源，所以服務只讓圖片、影片、音訊、PDF、純文字這幾種類型預覽（沒有 HTML、SVG），類型由服務照副檔名決定。檔案內容與檔名都不經過 GitHub。
- **要用只放阿舍雲的帳號。** 同一個 `<帳號>.github.io` 底下的網站共用同一個來源，讀得到彼此存在瀏覽器裡的登入狀態，所以不要跟其他網站共用帳號。

### 登入：Google 的憑證只用一次，之後用阿舍雲自己發的登入憑證

- Google 的登入元件給的憑證（ID token）約一小時就過期，不能拿來當長期的通行證。網頁拿到它之後立刻送到 `POST /web/v1/auth/login` 換成阿舍雲自己發的登入憑證，之後每個請求都帶這個。服務那邊只在登入當下驗一次 Google 的憑證；登入憑證閒置 90 天過期，最長 180 天：平常大約半年重新登入一次，到期時剛才的動作會在重新登入後接著完成。
- 登入憑證存在 `localStorage`（鍵名 `arthurDrive.session`）：重新整理、開新分頁都還是登入的，只有按「登出」才清掉。登出時也通知服務作廢這個憑證。
- 所有請求走同一個包裝：遇到 401（登入失效）就請你重新登入一次，成功後自動重送同一個請求；同時有好幾個請求遇到 401 也只跳一次登入。不做定時的靜默更新。
- 畫面上的鎖只是外觀，真正的關卡在服務：每個請求服務都現查權限，收回分享後對方的下一個請求就被拒絕。
- Google 用戶端 ID 不寫在網頁裡，而是從服務的 `GET /web/v1/ping` 拿（在阿舍雲管理裡設定），換用戶端不必改網頁。
- 連結有兩種。公開連結不用登入；不公開連結打開時服務回 401 `login_required`，網頁顯示「這個連結要登入才能看」的登入畫面（任何 Google 帳號都能登入，畫面上寫明擁有者看得到誰打開過），登入時把連結一起送給 `POST /web/v1/auth/login`，沒被分享任何東西的帳號也登入得了，登入後回到同一個連結。之後的請求同時帶連結與登入憑證，頂端顯示「不公開連結」與登入的帳號、可以登出。

### 檔案清單

- 清單有「類型」欄：服務照 Windows 檔案總管算好的字（例如「PDF 文件」，清單回應的 `type_name`），網頁不自己猜；可以照類型排序（資料夾一樣在前面，同類型照名稱）。手機上欄位放不下時，類型、時間、大小放在名稱下面那一行。

### 不在線上：6 秒連不到就照實說

第一個請求（ping）6 秒內沒有回應，就顯示離線畫面與上次記下的上線時段；已經顯示著清單的話，只在頂端加一條橫幅，清單留著。之後自己再試：間隔 15 秒、30 秒、1 分、2 分，之後每 5 分鐘；下一個上線時段開始後 45 秒一定試一次（電腦被叫醒、連上網路要一點時間）。分頁在背景時先不試，回到前景或瀏覽器回報重新連上網路時馬上試。重試用的是不必登入的 ping，一個開著的分頁最多每 15 秒一次。服務有回應但拒絕（例如請求太多、公開入口被關掉）算「連得到」，交給對應的畫面說明。網頁沒有輪詢：在線時、閒著時不發任何請求。

### 上傳：先問服務收不收，再送內容

- 每個檔案先送一個很小的預檢請求（`POST …/uploads`：路徑與大小），服務在收任何內容之前就確認權限、空間上限、單檔上限、同名檔案；同名時問你要不要覆蓋。通過了才 `PUT` 內容，服務一邊收一邊算 SHA-256，核對後才換上正式位置。
- 網頁不先在瀏覽器裡算 SHA-256：大檔案要整個讀過一遍，手機上很慢，而服務本來就會自己算、自己核對大小。
- 可以按按鈕選檔案或資料夾，也可以拖放。拖放的資料夾會一層一層讀進來，裡面空的資料夾也會建；用按鈕選資料夾時瀏覽器不會列出空的資料夾，所以只會傳有檔案的部分。拖到頁面上其他地方的檔案不會讓瀏覽器直接打開它而離開網頁。
- 失敗時分得出「可以重試」與「重試也沒用」：連不到、逾時、5xx、401、408、429 可以重試；其他 4xx（例如沒有權限、檔名不合規則、空間已滿）直接顯示原因。60 秒沒有進度就當成斷線。
- 登出時如果還有檔案在上傳，先問你要不要取消，登出後還沒傳完的都會取消；換成另一個帳號時，清單上已經結束的項目會清掉，上一個帳號的檔名不留在畫面上。

### 下載與預覽：登入憑證不出現在網址裡

- 下載：先用登入憑證換一張一次性的下載票（60 秒內有效、只能用一次、綁定單一檔案），再讓瀏覽器在隱藏的 iframe 裡打開帶票的網址。這樣下載交給瀏覽器自己處理（看得到進度、不必先把整個檔案讀進記憶體），而登入憑證不會出現在網址、瀏覽紀錄或伺服器紀錄裡。
- 下載可能沒開始的提示：存成檔案時 iframe 不會載入任何頁面；下載票失效等錯誤時服務回 JSON，iframe 會載入那一頁而觸發 `load`，這時提示「下載可能沒有開始」。iframe 是服務的網域，讀不到內容，只知道載入了一頁（Chromium 系的瀏覽器實測過：成功的下載不觸發 `load`）。
- 一次下載好幾個：勾選之後按「下載」，只選一個檔案時直接下載，其他情況請服務打包成 zip（`POST …/archives`），每秒問一次進度，好了再換下載票照上面的方式下載。超過服務設定的上限（預設壓縮前 2 GB）時服務直接拒絕，網頁寫出上限與這次選的大小。每個人都能勾選；刪除只有可以編輯的人有。
- 大圖示：圖片的縮圖由服務做（WebP，長邊 320px）。`<img>` 帶不了登入憑證，所以縮圖跟預覽一樣用請求讀成 blob 網址；只載捲到看得到的，同時最多 4 張（服務做縮圖的只有兩條執行緒）。做不出縮圖的照樣顯示類型圖示。往下層找的結果維持清單（要顯示所在位置）。清單或大圖示記在瀏覽器裡。
- 上傳整個資料夾時，每個檔案帶 `X-Arthur-Batch`（這一批的 UUID）與 `X-Arthur-Batch-Root`（資料夾的路徑，整串用 `encodeURIComponent` 編碼），服務在活動紀錄裡把這一批記成一筆。
- 預覽：圖片、純文字、影音、PDF 用帶登入憑證（或連結）的請求讀進來，做成 blob 網址顯示；30 秒沒有進度就放棄。服務的檔案回應帶著 `Content-Security-Policy: sandbox`，但 blob 網址的內容不受那個標頭影響，所以 PDF 照樣能用瀏覽器內建的檢視器顯示（Chromium 系的瀏覽器實測過）。純文字會判斷 UTF-8、UTF-16 與 Big5。服務回應檔案時一律帶 `nosniff` 與 `Content-Security-Policy: sandbox`，能不能預覽由服務自己的類型對照表決定，不採用上傳者說的類型。

### 網址：位置放在 `#` 後面

登入的人看到的網址是 `#item=<代號>`：代表「哪個項目」，不代表「給誰」，誰複製都一樣，打開時照每個人自己的權限算，項目改名或搬移（在檔案總管也一樣）之後照樣能用。網頁打開它時先向服務問這個項目對自己要從哪裡打開（`GET /web/v1/items/<代號>`），之後在畫面裡點來點去用的是 `#space=<空間>&path=<位置>`，每打開一個位置就把網址列換成那個位置的 `#item=`（不多一筆上一頁的紀錄），所以網址列隨時可以直接複製給別人；檔案的網址用選單的「複製網址」。打不開時（不存在、在垃圾桶、沒有權限）一律只說「找不到這個項目，或你目前登入的帳號沒有權限。」，沒登入時照樣先登入、登入後再打開。連結（公開與不公開）是 `#link=<隨機碼>&path=<位置>`。`#` 後面的部分不會送到 GitHub，所以連結的隨機碼與檔案位置都不會出現在 GitHub 的紀錄裡；網頁呼叫服務時，連結的隨機碼放在 `X-Arthur-Link` 標頭裡，不放在網址。

舊的分享網址（`#space=s<編號>`）照樣能用：那一筆的成員直接打開；其他人（擁有者、或有上層資料夾的人）網頁向服務問那筆分享現在在哪裡、用自己的權限從哪裡打開，打開後網址列換成 `#item=`；都打不開時是同一句「找不到」。

### 下載 App 的入口

`download.html` 是阿舍雲端硬碟 App 的下載頁：安裝檔放在 App 的 GitHub Release，這一頁只放連結，以及安裝時會看到的警告怎麼處理。網頁有兩個地方連過去：

- 頁尾的「下載阿舍雲端硬碟APP版」，在隱私權政策的連結上面；登入前後、經由連結打開時都有。
- 登入後頂端信箱左邊的「下載APP版」：清單長的時候，頁尾要捲到最下面才看得到，所以頂端另外放一個。手機上經由不公開連結登入時，頂端已經有連結的說明，放不下，這時只留頁尾的那一個。

### 安全上的取捨

- `index.html` 用 `Content-Security-Policy` 限制只能載入自己的程式與 Google 登入元件、只能連到 `config.js` 裡的那一個公開入口網址與 Google 登入元件（不開放整個 `*.ts.net` 與 localhost：網頁萬一被注入程式，資料也送不到別人的 Funnel）。程式不開放 inline；樣式為了 Google 登入元件開了 `'unsafe-inline'`。
- 所有畫面都用 DOM 一個一個元素建，不用 `innerHTML`：檔名與資料夾名稱永遠被當成文字，不會被當成網頁的一部分。原生的 `append` 會把陣列與 `null` 變成字串，所以統一用 `appendChildren`。
- 不用 cookie：服務也不收 cookie，別的網站沒辦法借你的瀏覽器替你發請求。
- 程式載入失敗（例如很舊的瀏覽器不支援 ES module）時，頁面上先放好的說明會留著，不會只剩一片空白。

### 參考的他人經驗

| 出處 | 他們遇到／學到的 | 這裡怎麼用 |
|---|---|---|
| [Google：驗證 ID token](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token) | ID token 約一小時過期，是用來證明「這個人現在登入了」，不是長期的通行證 | 只在登入當下換一次，之後用阿舍雲自己的登入憑證；401 時重新登入並重送 |
| [Google：OAuth 用戶端的規則](https://support.google.com/cloud/answer/15549257) | JavaScript 來源必須是 HTTPS（localhost 例外），沒登記的來源會被拒絕 | 網頁放 GitHub Pages；本機測試用 localhost |
| [web.dev：安全地提供使用者上傳的內容](https://web.dev/articles/securely-hosting-user-data) | 上傳的檔案跟網站同來源會變成攻擊入口；建議 `nosniff`、強制下載、`Content-Security-Policy: sandbox`，或放到不同來源 | 網頁與檔案本來就不同來源；檔案回應都帶這些標頭 |
| [tprynn：掃描 Funnel](https://tprynn.github.io/2023/07/10/tailscale-funnel-scanning.html)、[Attack Research 的普查](https://www.attackresearch.com/post/private-until-it-isn-t-frictionless-exposure-via-tailscale-funnels) | Funnel 的主機名稱會進憑證透明度紀錄，研究者列出數千個活著的節點 | 假設公開入口的網址人人知道：沒登入什麼都列不出來，連結用猜不到的隨機碼 |
| [Workbox：背景同步](https://developer.chrome.com/docs/workbox/modules/workbox-background-sync) | 只有網路失敗才重送，伺服器拒絕的不重送 | 上傳的「可以重試／重試也沒用」分類 |

### 檔案結構

```
arthur-drive-web/
├─ index.html          頁面骨架、Content-Security-Policy、圖示、程式載入失敗時的說明
├─ privacy.html        隱私權政策（中英文；Google 的 OAuth 同意畫面發布成正式版時要填它的網址）
├─ download.html       下載 App 的頁面（中英文；安裝檔在 App 的 GitHub Release，這裡只放連結與安裝說明）
├─ version.json        App 檢查新版時讀的版本資訊（照 android、windows、macos 分開；每個平台的 sha256 是 Release 上那個安裝檔的 SHA-256，App 下載後比對，不符就不打開。換了安裝檔一定要跟著改）
├─ css/style.css       外觀（手機與電腦共用）
├─ img/                favicon 與加到主畫面用的圖示：跟 App 同一套（金底深藍線），取自 arthur-drive-app 的 tool/make_icons.ps1 產生的檔案
├─ js/
│  ├─ config.js        公開入口的網址（API_BASE）：上線前要改這裡與 index.html 的 CSP
│  ├─ app.js           啟動、網址與畫面切換、帳號選單、登出
│  ├─ auth.js          Google 登入元件、換登入憑證、重新登入
│  ├─ api.js           所有請求的包裝：逾時、401 重新登入後重送、錯誤分類
│  ├─ browser.js       資料夾與檔案畫面、清單與大圖示、建資料夾、改名、移動、刪除與下載（含一次選好幾個）、資料夾資訊
│  ├─ thumbs.js        大圖示的縮圖：只載看得到的、同時最多 4 張、換資料夾時丟掉
│  ├─ upload.js        上傳佇列：預檢、送內容、重試、拖放與資料夾
│  ├─ preview.js       預覽圖片、文字、影音、PDF
│  ├─ offline.js       離線畫面與照上線時段再試
│  ├─ dialogs.js       對話框、選單、提示
│  ├─ dom.js           建元素的小工具（h、appendChildren、圖示）
│  ├─ format.js        大小、時間、時段的顯示（跟服務、阿舍雲管理同一套規則）
│  ├─ listing.js       排序與過濾
│  ├─ route.js         網址 # 後面的格式
│  └─ store.js         localStorage（登入憑證、上線時段、排序、清單或大圖示）
├─ tests/              在瀏覽器裡跑的單元測試（index.html、run.js）
└─ tools/stamp_version.py  出版時把 css／js 的引用加上 ?v=<版本>
```

### 已知限制

- iPhone 的 Safari、手機上用隱藏 iframe 下載，以及「下載可能沒有開始」的提示，還沒實際驗證過（只在 Chromium 系的瀏覽器測過）；不行的話要改成在原頁面打開下載網址。
- 沒有離線佇列：上傳到一半 host 不見，顯示失敗，等 host 回來再重新上傳。
- 沒有歷史版本。
- 資料夾選擇器（「上傳資料夾」）只拿得到檔案，空的子資料夾建不出來；用拖的才會建。
- 經由公開連結、沒登入的訪客，同一條連結共用一個打包的名額：有人正在打包時，其他人要等它好了才能打包。
- 經過 Funnel 傳大檔案的實際速度還沒量過。
- PDF 預覽時，瀏覽器內建檢視器的標題列與它自己的下載鈕顯示的是一串隨機的名稱（blob 網址），不是檔名；要存檔請按預覽視窗上方的「下載」。Safari 上的 PDF 預覽還沒實際驗證過。
- 離線畫面上「幾分鐘後自動再試」的倒數不會一秒一秒更新（刻意不開計時器），括號裡的時刻一直是對的。

---

# 架設 SOP / Setup Guide

## Part A. 環境需求

- 阿舍雲服務已經在執行，而且公開入口（Tailscale Funnel）設好了：步驟見外層 README 的上線 SOP。
- 在自己電腦上測試時需要 Python 3（只用它內建的靜態檔伺服器），或任何能提供靜態檔的伺服器。ES module 不能從 `file://` 載入，直接雙擊 `index.html` 打不開。

## Part B. 設定公開入口的網址

打開 `js/config.js`，把 `API_BASE` 改成公開入口的網址（阿舍雲管理「檢查」頁顯示的 Funnel 網址）：

```js
export const API_BASE = "https://<host 的名稱>.<tailnet>.ts.net";
```

最後不要加斜線。`index.html` 裡 `Content-Security-Policy` 的 `connect-src` 與 `frame-src` 也要換成同一個網址（取代裡面原本的 `https://arthur-drive.tail8461b4.ts.net`），否則瀏覽器會擋下連線。CSP 刻意只允許這一個主機，不開放整個 `*.ts.net`：網頁萬一被注入程式，登入憑證與檔案也送不到別人的 Funnel。

## Part C. 在自己電腦上測試

1. 在這個資料夾裡啟動靜態檔伺服器：

   ```powershell
   python -m http.server 8000
   ```

2. 阿舍雲管理 →「設定」→「另外允許的網頁來源」填 `http://localhost:8000`，按「儲存」。
3. Google Cloud 主控台裡，OAuth 用戶端的「已授權的 JavaScript 來源」加上 `http://localhost:8000`。
4. 瀏覽器打開 `http://localhost:8000/`。

改了程式之後重新整理沒有變化時，可能是瀏覽器的快取還在用舊的檔案：改用 `http://127.0.0.1:8000/` 打開（不同的網址，快取是分開的），或在開發者工具裡關掉快取。

## Part D. 跑測試

同樣用靜態檔伺服器，打開 `http://localhost:8000/tests/`。頁面最上面顯示通過與失敗的數量，下面列出每一項；失敗的項目會寫出預期與實際的值。測試不連服務（請求都換成假的），所以不需要服務在執行。

## Part E. 放上 GitHub Pages

1. 用一個只放阿舍雲的 GitHub 帳號或組織，建一個 repo，把這個資料夾的內容放進去（`index.html` 在最上層）。
2. repo 的 **Settings → Pages**：**Source** 選 **Deploy from a branch**，分支選 `main`、資料夾 `/ (root)`，存檔。幾分鐘後頁面上方會顯示網址。
3. 把這個網址填進阿舍雲管理 →「設定」→「網頁的網址」，並在 Google 的 OAuth 用戶端加上它的來源（`https://<帳號>.github.io`，不含路徑）。
4. 用手機與電腦各打開一次，確認登入、瀏覽、下載都正常。
5. Google OAuth 的同意畫面維持「測試」時，只有加進測試使用者名單的帳號能登入（最多 100 個）。要發布成正式版：Google Auth Platform →「品牌塑造」的「應用程式首頁」填這個網址、「隱私權政策」填 `<網址>privacy.html`，再到「目標對象」按「發布應用程式」。頁尾的隱私權政策連結就是給 Google 檢查首頁連得到它用的。

之後更新網頁就是把新的檔案推到這個 repo；`js/config.js` 記得保留你的網址。

出新版時，推之前先加上版本參數，瀏覽器才不會繼續用快取裡的舊 css／js：

```bash
python3 tools/stamp_version.py <版本>
```

它把 `index.html` 的 css／js 引用、`js/` 與 `tests/run.js` 裡每個相對路徑的 import 都改成 `?v=<版本>`，可以重複跑。之後新增的 import 也要帶 `?v=`（再跑一次就會補上）：同一個檔案用兩種網址載入，瀏覽器會當成兩個模組。

---

# English

## arthur-drive-web — The arthur-drive Web App

The arthur-drive web app: static files on GitHub Pages. After signing in with a Google account you browse, upload, download and preview files in the cloud see folder details (total size, how many folders and files inside) and search names through every subfolder; anyone who can edit (the owner, or people given edit access) can also upload folders, create folders, rename, move and delete (several at once by ticking them), and the top of the path is always 「阿舍雲端硬碟」 (people you share with see their shared items at that level), anyone holding a public link can view and download without signing in, and anyone holding an unlisted link can view or edit, as the link allows, after signing in with any Google account (when the owner sets a folder's unlisted link to "edit", they can do what an editor can, and the folder's limit and current usage show above the list). All data comes from the arthur-drive service's public entrance (Tailscale Funnel). This document has two independent parts; read whichever you need:

- **[Project Report](#project-report)**: why it lives on GitHub Pages, how sign-in works, the design of offline handling, uploads and downloads, the security trade-offs, and the known limitations.
- **[Setup Guide](#setup-guide)**: setting the public entrance address, testing on your own PC, running the tests, publishing on GitHub Pages.

The two parts are deliberately separate; don't read them interleaved. The report is background knowledge; the guide is an operating manual.

---

## Project Report

### What This Is

A single-page app written in plain JavaScript (ES modules), with no bundler and no third-party packages; it uses only what browsers provide, plus Google's sign-in component (Google Identity Services). It works in phone browsers too.

### System Architecture

```
arthur-drive/                outer folder, not deployed itself
├─ arthur-drive-host/        the arthur-drive service: its public entrance /web/v1 serves this web app
├─ arthur-drive-manager/     the arthur-drive manager: shares, links and web settings are granted there
├─ arthur-drive-web/         ← this repo
└─ arthur-drive-client/      the client module programs import
```

```
browser ── web app (https://<account>.github.io/…, static files only)
   │  fetch: Authorization: Bearer <session token>, or X-Arthur-Link for a link (both for an unlisted link)
   ▼
https://<host name>.<tailnet>.ts.net (Tailscale Funnel) ─▶ the arthur-drive service's public entrance (127.0.0.1:47422)
```

### Why GitHub Pages, with the data fetched from the service

- **The page opens even while the host sleeps.** If the service served the page itself, visitors would get the browser's error page whenever the host is asleep. On GitHub Pages the page always opens, and when the service can't be reached it says plainly "arthur-drive is offline right now" along with the usual online hours.
- **Google sign-in needs a fixed HTTPS origin.** An OAuth client's "Authorized JavaScript origins" must be HTTPS (only localhost is exempt) and registered in advance; a GitHub Pages address fits exactly.
- **The web app and uploaded files are different origins by nature.** The web app is on github.io and files download from ts.net, so even if a malicious file is opened, it cannot reach the web app's sign-in state. Neither file contents nor file names pass through GitHub.
- **Use an account that hosts only arthur-drive.** Sites under the same `<account>.github.io` share one origin and can read each other's sign-in state stored in the browser, so don't share the account with other sites.

### Sign-in: Google's credential is used once, then arthur-drive's own session token

- The credential (ID token) from Google's sign-in component expires in about an hour and cannot serve as a long-term pass. As soon as the web app gets it, it exchanges it at `POST /web/v1/auth/login` for a session token issued by arthur-drive, and every later request carries that. The service verifies Google's credential only at sign-in; the session token expires after 90 days unused and after 180 days at the latest, so in normal use you sign in again about twice a year, and whatever you were doing continues after that.
- The session token is kept in `localStorage` (key `arthurDrive.session`): reloading or opening a new tab keeps you signed in, and only "Sign out" clears it. Signing out also tells the service to revoke the token.
- Every request goes through one wrapper: on a 401 (session no longer valid) it asks you to sign in again once and then resends the same request automatically; several requests hitting 401 together still produce only one sign-in prompt. There is no periodic silent refresh.
- The lock on screen is cosmetic; the real gate is the service, which checks permissions on every request, so a revoked share fails on the other person's very next request.
- The Google client ID is not written into the web app; it comes from the service's `GET /web/v1/ping` (set in the manager), so switching clients needs no change to the web app.
- There are two kinds of link. A public link needs no sign-in; opening an unlisted link gets 401 `login_required` from the service, and the web app shows a sign-in screen saying the link needs a sign-in (any Google account works, and the screen says the owner can see who opened it). The sign-in sends the link along to `POST /web/v1/auth/login`, so an account with nothing shared with it can still sign in, and you return to the same link. Later requests carry both the link and the session token, and the top bar shows "不公開連結" (unlisted link) with the signed-in account and a sign-out option.

### The file list

- The list has a "類型" (Type) column: the word the service works out the way Windows File Explorer does (such as "PDF 文件", the listing's `type_name`); the web app doesn't guess. It can be sorted by type (folders still first, and names within a type). On phones, where the columns don't fit, the type, time and size go on the line under the name.

### Offline: say so after 6 seconds without an answer

If the first request (a ping) gets no answer within 6 seconds, the offline screen appears with the online hours recorded last time; if a listing is already on screen, only a banner appears at the top and the listing stays. It then retries on its own: after 15 seconds, 30 seconds, 1 minute, 2 minutes, then every 5 minutes, and always once 45 seconds after the next online window starts (waking the computer and getting back on the network takes a moment). It holds off while the tab is in the background and retries at once when the tab comes back to the front or the browser reports being back online. Retries use the ping, which needs no sign-in, so an open tab sends at most one every 15 seconds. A response that refuses (too many requests, the public entrance switched off) counts as "reachable" and is explained by the matching screen. The web app does not poll: while online and idle it sends no requests at all.

### Uploads: ask the service first, then send the content

- Each file first gets a tiny precheck request (`POST …/uploads`: path and size). Before receiving any content, the service checks permission, the storage quota, the per-file limit and name clashes; on a clash you are asked whether to overwrite. Only then is the content sent with `PUT`; the service computes the SHA-256 while receiving and moves the file into place only after verifying it.
- The web app does not compute SHA-256 in the browser first: large files would have to be read in full, which is slow on phones, and the service computes and verifies size and hash itself anyway.
- Files or folders can be picked with buttons or dragged in. Dropped folders are read level by level and empty folders inside them are created too; when a folder is picked with the button, the browser does not list empty folders, so only the parts holding files are uploaded. Files dropped elsewhere on the page do not make the browser open them and leave the web app.
- Failures are split into "worth retrying" and "retrying won't help": unreachable, timeouts, 5xx, 401, 408 and 429 can be retried; other 4xx (no permission, a name breaking the rules, storage full) show the reason directly. 60 seconds without progress counts as a dropped connection.
- If uploads are still running when you sign out, you are asked first, and signing out cancels whatever has not finished; when you switch to a different account, finished entries are cleared from the list, so the previous account's file names do not stay on screen.

### Downloads and previews: the session token never appears in a URL

- Download: the session token is first exchanged for a one-time download ticket (valid for 60 seconds, usable once, bound to one file), and the browser opens the URL carrying the ticket in a hidden iframe. The browser handles the download itself (with visible progress and no need to hold the whole file in memory), while the session token stays out of URLs, browsing history and server logs.
- "The download may not have started" notice: when the response is saved as a file, the iframe loads no page; when the service answers with an error (JSON, for example for an expired ticket), the iframe loads that page and fires `load`, and the web app shows the notice. The iframe is on the service's domain, so its content can't be read; all the web app learns is that a page loaded (tested in a Chromium-based browser: a successful download doesn't fire `load`).
- Downloading several at once: tick them and press 「下載」 (Download). A single file is downloaded directly; otherwise the service packs them into a zip (`POST …/archives`), the web app asks for progress every second, and once it's ready exchanges a download ticket and downloads as above. Over the service's limit (2 GB before compression by default) the service refuses outright, and the web app shows the limit and the size of this selection. Everyone can tick items; only people who can edit get Delete.
- Large icons: image thumbnails are made by the service (WebP, 320px on the long side). `<img>` can't carry the session token, so thumbnails are fetched into blob URLs like previews; only those scrolled into view are loaded, at most 4 at a time (the service makes thumbnails on two threads only). Files without a thumbnail keep their type icon. Search results below the current folder stay a list (they show where each item is). List or large icons is remembered in the browser.
- When a whole folder is uploaded, each file carries `X-Arthur-Batch` (the batch's UUID) and `X-Arthur-Batch-Root` (the folder's path, the whole string encoded with `encodeURIComponent`), and the service records the batch as one activity log entry.
- Preview: images, plain text, audio/video and PDF are fetched with the session token (or the link) and shown through blob URLs; it gives up after 30 seconds without progress. The service's file responses carry `Content-Security-Policy: sandbox`, but content behind a blob URL is not affected by that header, so PDFs still show in the browser's built-in viewer (tested in a Chromium-based browser). Plain text is detected as UTF-8, UTF-16 or Big5. The service always answers file requests with `nosniff` and `Content-Security-Policy: sandbox`, and whether a file can be previewed is decided by the service's own type table, never by the type the uploader claimed.

### Addresses: the location goes after `#`

Signed-in people see addresses of the form `#item=<code>`: it names an item, not who it is for, is the same whoever copies it, is judged by each person's own access, and keeps working after the item is renamed or moved (in File Explorer too). To open one, the web app first asks the service where that item opens for this person (`GET /web/v1/items/<code>`); moving around inside uses `#space=<space>&path=<location>`, and each time a location opens the address bar is replaced with that location's `#item=` (without an extra back-button entry), so the address bar can be copied for someone else at any time; a file's address comes from "複製網址" (Copy address) in its menu. When it cannot be opened (missing, in the trash, no access) the page only says "找不到這個項目，或你目前登入的帳號沒有權限。" (Item not found, or the signed-in account has no access); someone not signed in signs in first and it opens afterwards. A link (public or unlisted) is `#link=<random code>&path=<location>`. The part after `#` is never sent to GitHub, so neither a link's code nor file locations show up in GitHub's logs; when the web app calls the service, a link's code travels in the `X-Arthur-Link` header, not in the URL.

Old share addresses (`#space=s<id>`) still work: members of that share open it directly; for anyone else (the owner, or someone with a parent folder) the web app asks the service where the share is now and where to open it with their own access, and the address bar then switches to `#item=`; if neither works it is the same "not found".

### Getting to the app download page

`download.html` is the download page for the arthur-drive app: the installers are on the app's GitHub Releases, and this page only links to them and explains the warnings shown during installation. The web app links to it in two places:

- "下載阿舍雲端硬碟APP版" (download the arthur-drive app) in the footer, above the privacy policy link; it is there before and after sign-in, and when the page is opened through a link.
- "下載APP版" (download the app) to the left of the email address in the top bar after sign-in: with a long list the footer only shows after scrolling to the bottom, so the top bar carries a second one. On a phone, when signed in through an unlisted link, the top bar already shows the link's description and has no room left, so only the footer link remains.

### Security trade-offs

- `index.html` uses a `Content-Security-Policy` that only allows loading our own scripts and Google's sign-in component, and only connecting to the one public entrance address in `config.js` and Google's sign-in component (not all of `*.ts.net` or localhost: if the page were ever injected with code, data still could not be sent to someone else's Funnel). Inline scripts are not allowed; styles allow `'unsafe-inline'` for Google's sign-in component.
- Every screen is built element by element with the DOM, never `innerHTML`: file and folder names are always treated as text and can never become part of the page. The native `append` turns arrays and `null` into strings, so everything goes through `appendChildren`.
- No cookies: the service accepts none, so other sites cannot borrow your browser to send requests on your behalf.
- If the scripts fail to load (say, a very old browser without ES module support), the explanation placed in the page beforehand stays visible instead of a blank page.

### Prior Art

| Source | What they ran into / learned | How it is used here |
|---|---|---|
| [Google: verify the ID token](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token) | The ID token expires in about an hour; it proves "this person is signed in now", not a long-term pass | Exchanged once at sign-in for arthur-drive's own session token; on a 401, sign in again and resend |
| [Google: OAuth client rules](https://support.google.com/cloud/answer/15549257) | JavaScript origins must be HTTPS (localhost exempt); unregistered origins are refused | The web app lives on GitHub Pages; local testing uses localhost |
| [web.dev: securely hosting user data](https://web.dev/articles/securely-hosting-user-data) | Uploaded files on the site's own origin become an attack vector; recommends `nosniff`, forced downloads, `Content-Security-Policy: sandbox`, or a separate origin | The web app and the files are different origins anyway; file responses carry these headers |
| [tprynn: scanning Funnel](https://tprynn.github.io/2023/07/10/tailscale-funnel-scanning.html), [Attack Research's survey](https://www.attackresearch.com/post/private-until-it-isn-t-frictionless-exposure-via-tailscale-funnels) | Funnel host names land in Certificate Transparency logs; researchers listed thousands of live nodes | Assume everyone knows the public entrance address: nothing can be listed without signing in, and links use unguessable codes |
| [Workbox: background sync](https://developer.chrome.com/docs/workbox/modules/workbox-background-sync) | Only network failures are retried; requests the server refused are not | The "worth retrying / won't help" split for uploads |

### File Structure

```
arthur-drive-web/
├─ index.html          page skeleton, Content-Security-Policy, icons, the explanation shown if scripts fail to load
├─ privacy.html        the privacy policy (Chinese and English; its address goes into Google's OAuth consent screen when publishing it to production)
├─ download.html       the app download page (Chinese and English; the installers are on the app's GitHub Releases, this page only links to them and explains installation)
├─ version.json        the version information the app reads when checking for updates (split by android, windows, macos; each platform's sha256 is the SHA-256 of that installer on the Release: the app checks it after downloading and refuses to open a mismatch, so update it whenever the installer changes)
├─ css/style.css       the look (shared by phone and desktop)
├─ img/                favicon and home-screen icons: the same set as the app (navy lines on gold), taken from the files arthur-drive-app's tool/make_icons.ps1 generates
├─ js/
│  ├─ config.js        the public entrance address (API_BASE): change it and the CSP in index.html before going live
│  ├─ app.js           start-up, addresses and screen switching, account menu, sign-out
│  ├─ auth.js          Google's sign-in component, exchanging for a session token, signing in again
│  ├─ api.js           the wrapper for every request: timeouts, resend after re-sign-in on 401, error classes
│  ├─ browser.js       folder and file screens, list and large icons, create folder, rename, move, delete and download (incl. several at once), folder details
│  ├─ thumbs.js        thumbnails for large icons: only those in view, at most 4 at a time, dropped when the folder changes
│  ├─ upload.js        upload queue: precheck, sending content, retries, drag and drop, folders
│  ├─ preview.js       previews of images, text, audio/video, PDF
│  ├─ offline.js       the offline screen and retrying by the online hours
│  ├─ dialogs.js       dialogs, menus, notices
│  ├─ dom.js           small element-building helpers (h, appendChildren, icons)
│  ├─ format.js        how sizes, times and windows are shown (the same rules as the service and the manager)
│  ├─ listing.js       sorting and filtering
│  ├─ route.js         the format after # in the address
│  └─ store.js         localStorage (session token, online hours, sort order, list or large icons)
├─ tests/              unit tests that run in the browser (index.html, run.js)
└─ tools/stamp_version.py  adds ?v=<version> to the css/js references at release time
```

### Known Limitations

- Downloading through a hidden iframe on iPhone Safari and phones, and the "download may not have started" notice, have not been verified yet (only tested in Chromium-based browsers); if it fails there, it should open the download URL in the page itself instead.
- No offline queue: if the host disappears mid-upload, the upload shows as failed; upload again once the host is back.
- No version history.
- The folder picker (「上傳資料夾」, Upload folder) only gets files, so empty subfolders can't be created that way; dragging the folder in does create them.
- Visitors through a public link who aren't signed in share one zip slot per link: while one is being packed, others have to wait for it before packing their own.
- The real speed of large transfers through Funnel has not been measured.
- In a PDF preview, the browser's built-in viewer shows a random name (the blob URL) in its title bar and for its own download button, not the file name; to save the file, press 「下載」 (Download) at the top of the preview. PDF preview has not been verified in Safari yet.
- The "retrying in N minutes" countdown on the offline screen does not tick every second (deliberately, no timer for it); the time in parentheses is always correct.

---

# Setup Guide

## Part A. Requirements

- The arthur-drive service is running and its public entrance (Tailscale Funnel) is set up: see the Setup Guide in the outer README.
- Testing on your own PC needs Python 3 (only for its built-in static file server) or any server that can serve static files. ES modules cannot load from `file://`, so double-clicking `index.html` does not work.

## Part B. Set the public entrance address

Open `js/config.js` and set `API_BASE` to the public entrance address (the Funnel address shown on the manager's Checks page):

```js
export const API_BASE = "https://<host name>.<tailnet>.ts.net";
```

No trailing slash. Also replace the address in `connect-src` and `frame-src` of the `Content-Security-Policy` in `index.html` with the same one (in place of the `https://arthur-drive.tail8461b4.ts.net` there), or the browser will block the connection. The CSP deliberately allows only this one host rather than all of `*.ts.net`: if the page were ever injected with code, sign-in credentials and files still could not be sent to someone else's Funnel.

## Part C. Test on your own PC

1. Start a static file server in this folder:

   ```powershell
   python -m http.server 8000
   ```

2. Manager → "設定" (Settings) → "另外允許的網頁來源" (additional allowed web origins): enter `http://localhost:8000` and press "儲存" (Save).
3. In the Google Cloud console, add `http://localhost:8000` to the OAuth client's "Authorized JavaScript origins".
4. Open `http://localhost:8000/` in the browser.

If a reload after changing the code shows no difference, the browser cache may still be serving the old files: open `http://127.0.0.1:8000/` instead (a different address has a separate cache), or disable the cache in the developer tools.

## Part D. Run the tests

With the same static file server, open `http://localhost:8000/tests/`. The top of the page shows how many passed and failed, with every test listed below; failed ones show the expected and actual values. The tests do not talk to the service (every request is faked), so the service does not need to be running.

## Part E. Publish on GitHub Pages

1. Under a GitHub account or organization that hosts only arthur-drive, create a repo and put the contents of this folder in it (`index.html` at the top level).
2. In the repo's **Settings → Pages**: under **Source** choose **Deploy from a branch**, branch `main`, folder `/ (root)`, and save. After a few minutes the address appears at the top of the page.
3. Enter that address in the manager → "設定" (Settings) → "網頁的網址" (web app address), and add its origin (`https://<account>.github.io`, without the path) to Google's OAuth client.
4. Open it once on a phone and once on a computer, and check that signing in, browsing and downloading all work.
5. While Google's OAuth consent screen stays in "Testing", only accounts on the test-user list can sign in (up to 100). To publish it to production: in Google Auth Platform → "Branding", set "Application home page" to this address and "Privacy policy" to `<address>privacy.html`, then press "Publish app" under "Audience". The privacy policy link in the footer is there so Google can see that the home page links to it.

Updating the web app afterwards means pushing the new files to this repo; keep your address in `js/config.js`.

For a new version, add the version parameter before pushing so browsers stop using cached css/js:

```bash
python3 tools/stamp_version.py <version>
```

It changes the css/js references in `index.html` and every relative import in `js/` and `tests/run.js` to `?v=<version>`, and can be run again. New imports added later also need `?v=` (running it again adds it): the same file loaded under two URLs becomes two separate modules in the browser.
