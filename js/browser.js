// 檔案清單：資料夾瀏覽、麵包屑、排序、過濾、預覽、下載、資料夾資訊；可以編輯的人另外有上傳、建資料夾、
// 改名、移動、刪除，以及一次選好幾個刪除。搜尋框打字只過濾這一層，按 Enter 往所有子資料夾找。
//
// 畫面上看得到哪些按鈕，照服務回的 role（owner／editor／viewer）決定；這只是外觀，
// 真正的關卡在服務：每個請求都重新檢查權限。

import * as api from "./api.js?v=2.1.0";
import { actionDialog, closeMenu, confirmDialog, folderPicker, infoDialog, promptDialog, showMenu, toast } from "./dialogs.js?v=2.1.0";
import { appendChildren, button, clear, h, icon } from "./dom.js?v=2.1.0";
import { baseName, countText, formatBytes, formatExactBytes, formatTime, joinPath, nameProblem, normalizeName, parentPath, splitPath, stemLength } from "./format.js?v=2.1.0";
import { filterEntries, normalizeSort, rangeBetween, sortEntries, toggleSort, typeName } from "./listing.js?v=2.1.0";
import { kindIcon, openPreview, renderPreview } from "./preview.js?v=2.1.0";
import * as store from "./store.js?v=2.1.0";
import * as thumbs from "./thumbs.js?v=2.1.0";
import * as uploads from "./upload.js?v=2.1.0";

const ROLE_NAMES = { owner: "擁有者", editor: "可以編輯", viewer: "只能檢視" };
const REFRESH_AFTER_UPLOAD_MS = 800;
const STATS_TIMEOUT = 5 * 60 * 1000;
const SEARCH_LIMIT = 200; // 跟服務一次最多回的筆數一樣
const SEARCH_PARALLEL = 3; // 最上層搜尋同時找幾個分享

let ctx = null;
let view = null; // { space, path, listing, filter, ... 畫面元素 }
let loadGeneration = 0;
let sort = normalizeSort(store.load("sort"));
let layout = store.load("layout") === "grid" ? "grid" : "list"; // 清單或大圖示（記在瀏覽器裡）
let fileCleanup = () => {};
let refreshTimer = null;
let topSearch = null; // 最上層正在跑的搜尋（換了畫面或重新搜尋時，舊的結果不畫）
// 正在批次刪除：{ space, path, text }。放在模組裡而不是 view 上：背景重新整理會換掉 view，
// 刪除卻還在跑，不能讓新畫面以為沒在刪（按鈕又能按、進度不見）。
let deleteJob = null;

/**
 * ctx：main（放畫面的元素）、mode()（"user"／"link"）、spaces()、linkCode()、navigate(route)、
 * onOffline()（連不到）、reboot()（身分可能變了：重新登入、分享被收回）。
 */
export function init(context) {
  ctx = context;
  // Esc：取消選取。開著對話框或選單時 Esc 是關掉它們，不動選取。
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !view?.selected?.size || view.deleting) return;
    if (document.querySelector("dialog[open], .menu")) return;
    clearSelection();
  });
  // Ctrl／⌘＋F：跳到搜尋框（預覽或對話框開著時照瀏覽器原本的「尋找」）。
  document.addEventListener("keydown", (event) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== "f") return;
    if (document.querySelector("dialog[open], .viewer")) return;
    const box = ctx.main.querySelector("input.filter");
    if (!box) return;
    event.preventDefault();
    box.focus();
    box.select();
  });
}

export function current() {
  return view ? { space: view.space, path: view.path } : null;
}

export function forget() {
  view = null;
  thumbs.reset();
  loadGeneration += 1;
  fileCleanup();
  fileCleanup = () => {};
}

function routeFor(space, path = "") {
  return ctx.mode() === "link" ? { link: ctx.linkCode(), path } : { space, path };
}

function spaceInfo(space) {
  return ctx.spaces().find((item) => item.id === space) || null;
}

/** 不是擁有者時，清單上方的說明。可以編輯的連結另外說資料夾的上限（服務算的，刪掉的檔案在垃圾桶清掉之前也算）。 */
export function roleNote(role, quota) {
  if (role !== "editor") return "你可以檢視與下載這裡的檔案。";
  const base = "你可以在這裡上傳檔案與資料夾、新增資料夾、改名、搬移、刪除。";
  if (!quota || !Number.isFinite(quota.limit)) return base;
  return `${base}這個資料夾最多放 ${formatBytes(quota.limit)}，已經用了 ${formatBytes(quota.used)}（刪掉的檔案也算在內）。`;
}

function canWrite(role) {
  return role === "owner" || role === "editor";
}

// ---------------------------------------------------------------- 最上面一層「阿舍雲端硬碟」

/** 路徑最上面那一層的名稱：大家用的都是擁有者的雲端，所以不叫「我的」或「與我共用」。擁有者那層的名稱是服務給的（同一個字）。 */
export const TOP_NAME = "阿舍雲端硬碟";

/** 被分享的人的最上面一層：分享給他的項目都列在這裡。 */
export function showSpaces(spaces) {
  forget();
  const token = {};
  topSearch = token;
  const list = h("ul", { class: "rows" });
  const shareRows = [];
  for (const space of spaces) {
    const li = h(
        "li",
        { class: "row" },
        h(
          "a",
          { class: "row-main", href: hrefFor({ space: space.id, path: "" }) },
          icon(space.kind === "dir" ? "folder" : "file", space.kind === "dir" ? "type-dir" : "type-file"),
          h("span", { class: "row-text" }, h("span", { class: "row-name", text: space.name }), h("span", { class: "row-sub", text: ROLE_NAMES[space.role] || "" })),
        ),
        h("span", { class: "row-role", text: ROLE_NAMES[space.role] || "" }),
      );
    shareRows.push({ li, name: space.name });
    list.append(li);
  }
  const filterInput = searchInput();
  const results = h("ul", { class: "rows", hidden: true });
  const shares = h("div", { class: "list shares" }, list, results);
  const note = h("div", { class: "search-note", hidden: true });
  const endSearch = () => {
    topSearch = token; // 還在跑的搜尋回來時不要畫
    note.hidden = true;
    results.hidden = true;
    list.hidden = false;
    shares.classList.remove("searching");
  };
  filterInput.addEventListener("input", () => {
    endSearch();
    const needle = filterInput.value.trim().normalize("NFC").toLocaleLowerCase();
    for (const { li, name } of shareRows) li.hidden = Boolean(needle) && !name.normalize("NFC").toLocaleLowerCase().includes(needle);
  });
  filterInput.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    const query = filterInput.value.trim();
    if (!query) return;
    for (const { li } of shareRows) li.hidden = false;
    const mine = {};
    topSearch = mine;
    list.hidden = true;
    results.hidden = false;
    shares.classList.add("searching");
    searchEverywhere(spaces, query, { isCurrent: () => topSearch === mine && results.isConnected, results, note, onClear: () => {
      filterInput.value = "";
      endSearch();
    } });
  });
  clear(ctx.main).append(
    h(
      "section",
      { class: "browser" },
      h(
        "div",
        { class: "toolbar" },
        h("nav", { class: "crumbs", "aria-label": "目前的位置" }, h("span", { class: "crumb current", text: TOP_NAME })),
        h("div", { class: "actions" }, h("label", { class: "filter-box" }, icon("search"), filterInput)),
      ),
      h("p", { class: "muted intro", text: "這些是別人用阿舍雲分享給你的檔案與資料夾。" }),
      note,
      shares,
    ),
  );
}

function hrefFor(route) {
  return ctx.hrefFor(route);
}

// ---------------------------------------------------------------- 載入

/** 打開一個位置（資料夾或檔案）。quiet：背景重新整理，不顯示「載入中」，也不清掉過濾的文字。 */
export async function open(space, path, { quiet = false } = {}) {
  const generation = ++loadGeneration;
  const sameLocation = view && view.space === space && view.path === path;
  if (!quiet && !sameLocation) showLoading(space, path);
  let listing;
  try {
    listing = await api.request("GET", api.spaceUrl(space, "entries", path));
  } catch (error) {
    if (generation !== loadGeneration) return;
    showLoadError(error, space, path, { quiet, listed: Boolean(sameLocation && view.listing) });
    return;
  }
  // 慢的回應不能蓋掉之後才打開的位置（使用者可能已經點進別的資料夾了）。
  if (generation !== loadGeneration) return;
  const filter = sameLocation ? view.filter : "";
  // 背景重新整理時保留選取（還在清單裡的才留）與往下層找的結果；換了位置就重新開始。
  const selected = sameLocation && view.selected ? view.selected : new Set();
  const search = sameLocation ? view.search : null;
  if (listing.type === "dir") renderFolder(space, path, listing, filter, selected, search);
  else renderFile(space, path, listing);
  // 目前位置的網址代號（登入的人才有）：網址列換成 #item=<代號>，隨時可以直接複製給別人。
  if (listing.item) ctx.onPlace?.({ space, path, item: listing.item });
}

export function refresh({ quiet = true } = {}) {
  if (view) return open(view.space, view.path, { quiet });
  return Promise.resolve();
}

/**
 * 有檔案傳完（path：檔案的完整位置）。會改變正在看的畫面的話，稍等一下再重新整理（一批小檔案不必每個都重整一次）：
 * 資料夾畫面是放進這個資料夾或它底下任何地方（上傳資料夾時會多出子資料夾），檔案畫面是上傳的就是這個檔案（新版本）。
 */
export function uploaded(space, path) {
  if (!view?.listing || view.space !== space) return;
  const here = view.path;
  const affected = view.listing.type === "dir" ? here === "" || path.startsWith(`${here}/`) : path === here;
  if (!affected) return;
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => refresh(), REFRESH_AFTER_UPLOAD_MS);
}

function showLoading(space, path) {
  fileCleanup();
  fileCleanup = () => {};
  view = { space, path, listing: null, filter: "" };
  clear(ctx.main).append(
    h(
      "section",
      { class: "browser" },
      h("div", { class: "toolbar" }, crumbsFor(space, path)),
      h("div", { class: "list" }, h("div", { class: "list-empty" }, h("div", { class: "spinner", "aria-hidden": "true" }), h("p", { text: "載入中…" }))),
    ),
  );
}

/** quiet：背景的重新整理；listed：畫面上正顯示著這個位置的清單。 */
function showLoadError(error, space, path, { quiet, listed }) {
  if (error instanceof api.OfflineError) {
    // 頂端的橫幅負責說明與重試，連回來時重新整理這個位置。已經顯示著的清單留著（自己按重新整理也一樣）；
    // 還沒有清單的話，那裡只寫一句話。
    ctx.onOffline(false);
    if (listed) return;
  } else if (error instanceof api.ApiError && (error.status === 401 || error.code === "link_invalid")) {
    ctx.reboot();
    return;
  } else if (error instanceof api.ApiError && error.status === 403 && ctx.mode() === "user") {
    toast(error.message, { kind: "error" });
    ctx.reboot(); // 分享可能剛被收回：重新拿一次能看的項目
    return;
  }
  if (quiet && listed) {
    toast(`重新整理失敗：${api.describeError(error)}`, { kind: "error" });
    return;
  }
  let title = "讀不到這個位置";
  let message = api.describeError(error);
  if (error instanceof api.ApiError && error.status === 404) {
    title = "找不到這個位置";
    message = "可能已經被移走、改名或刪掉了。";
  } else if (error instanceof api.OfflineError) {
    title = "阿舍雲現在不在線上";
    message = "連回來之後會自動重新整理。";
  }
  const actions = [button({ icon: "refresh", text: "重試", onclick: () => open(space, path) })];
  if (path) actions.unshift(button({ text: "回到上一層", onclick: () => ctx.navigate(routeFor(space, parentPath(path))) }));
  view = { space, path, listing: null, filter: "" };
  clear(ctx.main).append(
    h(
      "section",
      { class: "browser" },
      h("div", { class: "toolbar" }, crumbsFor(space, path)),
      h("div", { class: "list" }, h("div", { class: "list-empty" }, icon("alert", "big"), h("h2", { text: title }), h("p", { text: message }), h("div", { class: "notice-actions" }, actions))),
    ),
  );
}

// ---------------------------------------------------------------- 麵包屑

function crumbsFor(space, path) {
  const items = [];
  if (ctx.mode() === "user" && space !== "drive") items.push({ name: TOP_NAME, route: { space: null, path: "" } });
  // 拿連結進來的人沒有「分享給我的項目」可以列：最上面照樣寫「阿舍雲端硬碟」，但不能點。
  if (ctx.mode() === "link") items.push({ name: TOP_NAME, route: null });
  items.push({ name: spaceInfo(space)?.name || "…", route: routeFor(space, "") });
  const segments = splitPath(path);
  segments.forEach((name, index) => items.push({ name, route: routeFor(space, segments.slice(0, index + 1).join("/")) }));
  const nav = h("nav", { class: "crumbs", "aria-label": "目前的位置" });
  items.forEach((item, index) => {
    if (index > 0) nav.append(icon("chevron-right", "crumb-sep"));
    if (index === items.length - 1) nav.append(h("span", { class: "crumb current", "aria-current": "page", text: item.name, title: item.name }));
    else if (!item.route) nav.append(h("span", { class: "crumb", text: item.name, title: item.name }));
    else nav.append(h("a", { class: "crumb", href: hrefFor(item.route), text: item.name, title: item.name }));
  });
  return nav;
}

// ---------------------------------------------------------------- 資料夾

function renderFolder(space, path, listing, filter, selected = new Set(), search = null) {
  fileCleanup();
  fileCleanup = () => {};
  const role = listing.role;
  const writable = canWrite(role);
  const rows = h("ul", { class: "rows" });
  const filterInput = searchInput();
  filterInput.value = filter;
  const fileInput = h("input", { type: "file", multiple: true, hidden: true });
  const folderInput = h("input", { type: "file", hidden: true, webkitdirectory: true });
  const actions = h("div", { class: "actions" }, h("label", { class: "filter-box" }, icon("search"), filterInput));
  if (writable) {
    const uploadButton = button({ icon: "upload", text: "上傳", kind: "primary" });
    uploadButton.addEventListener("click", () => {
      showMenu(uploadButton, [
        { icon: "file", text: "上傳檔案", onclick: () => fileInput.click() },
        { icon: "folder", text: "上傳資料夾", onclick: () => folderInput.click() },
      ]);
    });
    uploadButton.setAttribute("aria-haspopup", "menu");
    actions.append(uploadButton);
    actions.append(button({ icon: "folder-plus", text: "新資料夾", onclick: () => makeFolder() }));
  }
  // 目前這個資料夾（含分享的起點本身）的資訊：起點在最上層沒有 ⋮，只能從這裡看。
  actions.append(
    button({
      icon: "info",
      label: "資料夾資訊",
      kind: "icon",
      onclick: () => folderInfo(space, { name: path ? baseName(path) : spaceInfo(space)?.name || "…", mtime: listing.mtime }, path),
    }),
  );
  const layoutButton = button({ icon: layout === "grid" ? "list" : "grid", label: layout === "grid" ? "清單" : "大圖示", kind: "icon", onclick: () => toggleLayout(layoutButton) });
  actions.append(layoutButton);
  actions.append(button({ icon: "refresh", label: "重新整理", kind: "icon", onclick: () => refresh({ quiet: false }) }));
  // 選了東西時，工具列右邊換成這一列。
  const selectCount = h("span", { class: "select-count", "aria-live": "polite" });
  const selectBar = h(
    "div",
    { class: "select-bar", hidden: true },
    selectCount,
    button({ icon: "check", text: "全選", onclick: () => selectAllVisible() }),
    button({ icon: "download", text: "下載", onclick: () => downloadSelected() }),
    writable ? button({ icon: "trash", text: "刪除", kind: "danger", onclick: () => deleteSelected() }) : null,
    button({ icon: "close", label: "取消選取", kind: "icon", onclick: () => clearSelection() }),
  );

  const head = h("div", { class: "list-head", role: "presentation" });
  // 每個人都能選（選了可以一起下載）；刪除只有可以編輯的人有。
  const list = h("div", { class: "list selectable" }, head, rows);
  const searchNote = h("div", { class: "search-note", hidden: true });
  const here = path ? baseName(path) : spaceInfo(space)?.name || "這裡";
  const overlay = h("div", { class: "drop-overlay", hidden: true }, icon("upload", "big"), h("p", { text: `放開就上傳到「${here}」` }));
  const section = h(
    "section",
    { class: "browser" },
    h("div", { class: "toolbar" }, crumbsFor(space, path), actions, selectBar),
    role !== "owner" ? h("p", { class: "role-note" }, icon(role === "editor" ? "edit" : "eye"), h("span", { text: roleNote(role, listing.quota) })) : null,
    searchNote,
    list,
    overlay,
    fileInput,
    folderInput,
  );
  const names = new Set(listing.entries.map((entry) => entry.name));
  view = {
    space,
    path,
    listing,
    filter,
    rows,
    head,
    list,
    section,
    filterInput,
    actions,
    selectBar,
    selectCount,
    selected: new Set([...selected].filter((name) => names.has(name))),
    anchor: null,
    rowsByName: new Map(),
    headCheck: null,
    deleting: Boolean(deleteJob && deleteJob.space === space && deleteJob.path === path),
    searchNote,
    search: null, // { query, token, results, truncated }：往下層找的結果取代清單（下面接回重新整理前的）
  };
  clear(ctx.main).append(section);

  filterInput.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    searchHere(filterInput.value);
  });
  filterInput.addEventListener("input", () => {
    view.filter = filterInput.value;
    endSearchHere();
    // 過濾掉的項目不留在選取裡：看不到的東西不該被一起刪掉。
    const visible = new Set(visibleEntries().map((entry) => entry.name));
    for (const name of [...view.selected]) if (!visible.has(name)) view.selected.delete(name);
    drawRows();
  });
  fileInput.addEventListener("change", () => {
    const files = [...fileInput.files].map((file) => ({ file, rel: file.name }));
    fileInput.value = "";
    queueUploads(files);
  });
  folderInput.addEventListener("change", () => {
    const files = uploads.readFolderInput(folderInput.files);
    folderInput.value = "";
    queueUploads(files);
  });
  if (writable) enableDrop(section, overlay);
  thumbs.reset(`${space}\u0000${path}`);
  drawHead();
  drawRows();
  if (search) {
    view.search = search; // 同一個物件：還在跑的搜尋回來時 token 對得上，照樣畫上去
    drawSearchHere();
  }
}

function drawHead() {
  const { head } = view;
  const column = (key, text, extra) => {
    const active = sort.key === key;
    return h(
      "button",
      {
        type: "button",
        class: `col col-${key} ${extra || ""} ${active ? "active" : ""}`.trim(),
        "aria-label": `照${text}排序`,
        onclick: () => {
          sort = toggleSort(sort, key);
          store.save("sort", sort);
          drawHead();
          drawRows();
        },
      },
      h("span", { text }),
      active ? icon(sort.dir === 1 ? "arrow-up" : "arrow-down", "sort-mark") : null,
    );
  };
  view.headCheck = null;
  let check = null;
  {
    const box = h("input", { type: "checkbox", "aria-label": "全選" });
    box.addEventListener("click", () => {
      if (allVisibleSelected()) clearSelection();
      else selectAllVisible();
    });
    view.headCheck = box;
    check = h("label", { class: "col col-check" }, box);
  }
  // appendChildren：只能檢視的人沒有勾選框（check 是 null），原生的 append 會把 null 變成「null」這段字。
  appendChildren(clear(head), [
    check,
    column("name", "名稱"),
    column("type", "類型"),
    column("mtime", "修改時間"),
    column("size", "大小"),
    h("span", { class: "col col-more" }),
  ]);
  updateSelection();
}

function visibleEntries() {
  return sortEntries(filterEntries(view.listing.entries, view.filter), sort);
}

function drawRows() {
  const { rows, listing, space, path } = view;
  closeMenu();
  thumbs.unobserveAll();
  clear(rows);
  // 大圖示只用在這一層的清單；往下層找的結果維持清單（要顯示所在位置）。
  const grid = layout === "grid" && !view.search;
  view.list.classList.toggle("grid", grid);
  view.rowsByName = new Map();
  const entries = visibleEntries();
  if (!listing.entries.length) {
    rows.append(
      h(
        "li",
        { class: "list-empty" },
        icon("folder", "big"),
        h("p", { text: "這個資料夾是空的" }),
        canWrite(listing.role) ? h("p", { class: "muted", text: "把檔案拖進這裡，或按「上傳」。" }) : null,
      ),
    );
    updateSelection();
    return;
  }
  if (!entries.length) {
    rows.append(
      h(
        "li",
        { class: "list-empty" },
        h("p", { text: `這一層沒有名稱含有「${view.filter.trim()}」的項目` }),
        h("p", { class: "muted", text: "按 Enter 往所有子資料夾找。" }),
      ),
    );
    updateSelection();
    return;
  }
  const files = entries.filter((entry) => entry.type === "file");
  for (const entry of entries) {
    const entryPath = joinPath(path, entry.name);
    const isDir = entry.type === "dir";
    // 手機上欄位放不下：類型、時間、大小放在名稱下面那一行。
    const kind = typeName(entry);
    const meta = isDir ? `${kind} · ${formatTime(entry.mtime)}` : `${kind} · ${formatTime(entry.mtime)} · ${formatBytes(entry.size)}`;
    let typeIcon = isDir ? icon("folder", "type-dir") : icon(kindIcon(entry.preview), `type-${entry.preview || "file"}`);
    if (grid) {
      const slot = h("span", { class: "thumb" }, typeIcon);
      if (!isDir && entry.preview === "image") thumbs.watch(slot, space, entryPath, entry);
      typeIcon = slot;
    }
    const text = h("span", { class: "row-text" }, h("span", { class: "row-name", text: entry.name, title: entry.name }), h("span", { class: "row-sub", text: meta }));
    const main = isDir
      ? h("a", { class: "row-main", href: hrefFor(routeFor(space, entryPath)) }, typeIcon, text)
      : h("button", { type: "button", class: "row-main", onclick: () => preview(files, files.indexOf(entry)) }, typeIcon, text);
    // Ctrl／⌘＋點一下：多選；Shift＋點一下：連續選。不打開。
    {
      main.addEventListener("click", (event) => {
        if (!(event.metaKey || event.ctrlKey || event.shiftKey)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        toggleSelected(entry.name, event.shiftKey);
      }, true); // capture：比檔案列本身的「預覽」先處理
    }
    let check = null;
    let box = null;
    {
      box = h("input", { type: "checkbox", "aria-label": `選取「${entry.name}」` });
      // 不能 preventDefault：取消 click 會讓瀏覽器在事件結束後把勾選狀態改回去，蓋掉 updateSelection 畫的。
      box.addEventListener("click", (event) => toggleSelected(entry.name, event.shiftKey));
      check = h("label", { class: "row-check" }, box);
    }
    const more = button({ icon: "more", label: `「${entry.name}」的動作`, kind: "icon row-more" });
    more.setAttribute("aria-haspopup", "menu");
    const itemsFor = () => menuFor(entry, entryPath, files);
    more.addEventListener("click", (event) => {
      event.stopPropagation();
      showMenu(more, itemsFor());
    });
    const li = h(
      "li",
      { class: `row ${isDir ? "is-dir" : "is-file"}` },
      check,
      main,
        h("span", { class: "row-type", text: kind, title: kind }),
        h("span", { class: "row-mtime", text: formatTime(entry.mtime) }),
      h("span", { class: "row-size", text: isDir ? "—" : formatBytes(entry.size) }),
      more,
    );
    rowMenu(li, more, itemsFor);
    rows.append(li);
    if (box) view.rowsByName.set(entry.name, { li, box });
  }
  updateSelection();
}

/** 清單 ⇄ 大圖示。 */
function toggleLayout(layoutButton) {
  layout = layout === "grid" ? "list" : "grid";
  store.save("layout", layout);
  const next = button({ icon: layout === "grid" ? "list" : "grid", label: layout === "grid" ? "清單" : "大圖示", kind: "icon", onclick: () => toggleLayout(next) });
  layoutButton.replaceWith(next);
  next.focus();
  // 往下層找的結果一律是清單：只記下選擇，清掉搜尋回到這一層時才換。
  if (view?.rows && !view.search) drawRows();
}

// ---------------------------------------------------------------- 一次選好幾個（下載、刪除）

function visibleNames() {
  return visibleEntries().map((entry) => entry.name);
}

function allVisibleSelected() {
  const names = visibleNames();
  return names.length > 0 && names.every((name) => view.selected.has(name));
}

function toggleSelected(name, range) {
  if (!view || view.deleting) return;
  if (range && view.anchor !== null) {
    for (const item of rangeBetween(visibleNames(), view.anchor, name)) view.selected.add(item);
  } else if (view.selected.has(name)) {
    view.selected.delete(name);
  } else {
    view.selected.add(name);
  }
  view.anchor = name;
  updateSelection();
}

function selectAllVisible() {
  if (!view || view.deleting) return;
  for (const name of visibleNames()) view.selected.add(name);
  updateSelection();
}

function clearSelection() {
  if (!view?.selected) return;
  view.selected.clear();
  view.anchor = null;
  updateSelection();
}

/** 把選取的狀態畫到畫面上：勾選框、反白、工具列換成選取列。 */
function updateSelection() {
  if (!view?.selectBar) return;
  const count = view.selected.size;
  view.list.classList.toggle("selecting", count > 0);
  view.actions.hidden = count > 0;
  view.selectBar.hidden = count === 0;
  view.selectCount.textContent = view.deleting && deleteJob ? deleteJob.text : `已選 ${count} 項`;
  for (const button of view.selectBar.querySelectorAll("button")) button.disabled = view.deleting;
  for (const [name, { li, box }] of view.rowsByName) {
    const on = view.selected.has(name);
    box.checked = on;
    box.disabled = view.deleting;
    li.classList.toggle("selected", on);
  }
  if (view.headCheck) {
    const all = allVisibleSelected();
    view.headCheck.checked = all;
    view.headCheck.indeterminate = count > 0 && !all;
    view.headCheck.disabled = view.deleting || !visibleNames().length;
  }
}

/** 刪除選取的項目：一個一個送，有失敗的不中斷，最後一起說。連不上或身分失效時就停。 */
async function deleteSelected() {
  if (!view || view.deleting || deleteJob) return;
  const { space, path, listing } = view;
  const chosen = listing.entries.filter((entry) => view.selected.has(entry.name));
  if (!chosen.length) return;
  const folders = chosen.filter((entry) => entry.type === "dir").length;
  const owner = listing.role === "owner";
  const ok = await confirmDialog({
    title: `要刪除 ${chosen.length} 個項目嗎？`,
    message: `${countText({ folders, files: chosen.length - folders })}${folders ? "（資料夾連同裡面所有的東西）" : ""}會移到阿舍雲的垃圾桶，${owner ? "可以在阿舍雲管理的「垃圾桶」救回" : "擁有者救得回來"}。`,
    confirm: "刪除",
    danger: true,
  });
  if (!ok || !view || view.space !== space || view.path !== path || deleteJob) return;
  const here = () => view && view.space === space && view.path === path;
  // 一個一個送、每次才讀憑證：中間換了身分（另一條連結、另一個帳號）就停，不刪到另一個地方同名的東西。
  const who = ctx.identity?.();
  deleteJob = { space, path, text: `刪除中 1 / ${chosen.length}` };
  view.deleting = true;
  updateSelection();
  let done = 0;
  let stopped = null;
  const failed = [];
  for (const [index, entry] of chosen.entries()) {
    deleteJob.text = `刪除中 ${index + 1} / ${chosen.length}`;
    if (here()) view.selectCount.textContent = deleteJob.text;
    try {
      if (ctx.identity && ctx.identity() !== who) throw new api.IdentityChanged();
      await api.request("DELETE", api.spaceUrl(space, "entries", joinPath(path, entry.name)));
      done += 1;
    } catch (error) {
      if (error instanceof api.IdentityChanged || error instanceof api.OfflineError || (error instanceof api.ApiError && (error.status === 401 || error.code === "link_invalid"))) {
        stopped = error;
        break;
      }
      failed.push({ name: entry.name, reason: api.describeError(error) });
    }
  }
  deleteJob = null;
  if (here()) {
    view.deleting = false;
    clearSelection();
  }
  if (stopped) {
    if (done) toast(`已把 ${done} 個項目移到垃圾桶，其餘的沒有刪`, { kind: "info" });
    actionFailed(stopped, "刪除");
    if (!(stopped instanceof api.ApiError || stopped instanceof api.IdentityChanged)) refresh();
    return;
  }
  if (!failed.length) {
    toast(`已把 ${done} 個項目移到垃圾桶`, { kind: "success" });
  } else {
    const first = failed[0];
    const more = failed.length > 1 ? `等 ${failed.length} 個` : "";
    toast(`已刪除 ${done} 個，「${first.name}」${more}沒刪成：${first.reason}`, { kind: "error", timeout: 10000 });
  }
  refresh();
}

function menuFor(entry, entryPath, files) {
  const { space, listing } = view;
  const role = listing.role;
  const items = [];
  if (entry.type === "dir") {
    items.push({ icon: "folder", text: "打開", onclick: () => ctx.navigate(routeFor(space, entryPath)) });
    items.push({ icon: "download", text: "下載", onclick: () => downloadFolder(space, entryPath) });
    items.push({ icon: "info", text: "資料夾資訊", onclick: () => folderInfo(space, entry, entryPath) });
  } else {
    items.push({ icon: "eye", text: "預覽", onclick: () => preview(files, files.indexOf(entry)) });
    items.push({ icon: "download", text: "下載", onclick: () => download(space, entryPath) });
  }
  if (ctx.mode() === "user") items.push({ icon: "link", text: "複製網址", onclick: () => copyAddress(space, entryPath) });
  // 清單裡的項目都在分享的起點底下，所以可以編輯的人都能改名、搬移、刪除（起點本身不會出現在清單裡）。
  items.push(...organizeItems(space, entry, entryPath, role));
  return items;
}

/** 資料夾資訊：先開視窗，大小與內含的數目由服務掃完再補上（大的資料夾要一陣子）。 */
async function folderInfo(space, entry, entryPath) {
  const location = [];
  // 被分享的人從「阿舍雲端硬碟 / 分享名稱」寫起；拿連結進來的人從連結的名稱寫起。
  // 起點本身（entryPath 是空的）的上一層：被分享的人是「阿舍雲端硬碟」，擁有者的根目錄與連結的起點沒有上一層。
  if (ctx.mode() === "user" && space !== "drive") location.push(TOP_NAME);
  if (entryPath) location.push(spaceInfo(space)?.name || "…", ...splitPath(parentPath(entryPath)));
  const size = h("dd", { text: "計算中…" });
  const count = h("dd", { text: "計算中…" });
  infoDialog({
    title: "資料夾資訊",
    rows: [
      ["名稱", entry.name],
      ["位置", location.join(" / ") || "—"],
      ["大小", size],
      ["內含", count],
      ["修改時間", formatTime(entry.mtime) || "—"],
    ],
  });
  // 整個雲端硬碟要掃很久：給 5 分鐘，逾時只在視窗裡說，不當成離線。視窗關掉後才回來的結果丟掉。
  try {
    const stats = await api.request("GET", api.spaceUrl(space, "stats", entryPath), { timeout: STATS_TIMEOUT });
    if (!size.isConnected) return;
    // 服務掃太久會先停（truncated）：數字是「至少」。
    const atLeast = stats.truncated ? "至少 " : "";
    size.textContent = `${atLeast}${formatBytes(stats.size)}（${formatExactBytes(stats.size)}）`;
    count.textContent = `${atLeast}${countText(stats)}`;
  } catch (error) {
    if (!size.isConnected) return;
    const why = error instanceof api.OfflineError && error.reason === "timeout" ? "花太久了" : api.describeError(error);
    size.textContent = `算不出來：${why}`;
    count.textContent = "—";
  }
}

// ---------------------------------------------------------------- 往下層找

function searchInput() {
  return h("input", {
    class: "input filter",
    type: "search",
    placeholder: "搜尋（Enter 往下層找）",
    title: "打字只看這一層；按 Enter 往所有子資料夾找",
    "aria-label": "搜尋名稱：打字只看這一層，按 Enter 往所有子資料夾找",
    enterkeyhint: "search",
    autocomplete: "off",
  });
}

/** 搜尋結果的「所在位置」：相對於開始找的資料夾（base）的上一層；就在 base 裡的寫「（這裡）」。prefix 是最上層搜尋時的分享名稱。 */
export function resultLocation(path, base, prefix = "") {
  const rest = splitPath(parentPath(path)).slice(splitPath(base).length);
  const parts = prefix ? [prefix, ...rest] : rest;
  return parts.length ? parts.join(" / ") : "（這裡）";
}

export const SEARCH_TRUNCATED = "結果太多，只列出前 200 筆；請把字打得更完整，或到下一層資料夾再找。";

function searchUrl(space, path, query) {
  return `${api.spaceUrl(space, "search", path)}?q=${encodeURIComponent(query)}`;
}

/** 在目前的資料夾往下層找。 */
async function searchHere(value) {
  const query = value.trim();
  if (!view || !query) return;
  const { space, path } = view;
  clearSelection();
  const token = {};
  view.search = { query, token, results: null, truncated: false };
  drawSearchHere();
  let found;
  try {
    found = await api.request("GET", searchUrl(space, path, query));
  } catch (error) {
    if (view?.search?.token !== token) return;
    endSearchHere();
    actionFailed(error, "搜尋");
    return;
  }
  if (view?.search?.token !== token) return;
  view.search.results = found.results.map((item) => ({ space, item }));
  view.search.truncated = Boolean(found.truncated);
  drawSearchHere();
}

function endSearchHere() {
  if (!view?.search) return;
  view.search = null;
  view.searchNote.hidden = true;
  view.head.hidden = false;
  view.list.classList.remove("searching");
  drawRows();
}

function drawSearchHere() {
  const { search, space, path, rows, head, list, searchNote } = view;
  closeMenu();
  view.rowsByName = new Map();
  head.hidden = true;
  thumbs.unobserveAll();
  list.classList.remove("grid"); // 搜尋結果一律是清單（要顯示所在位置）
  list.classList.add("searching");
  const here = path ? baseName(path) : spaceInfo(space)?.name || "這裡";
  drawResults(rows, searchNote, {
    title: `在「${here}」裡找「${search.query}」`,
    results: search.results,
    truncated: search.truncated,
    locate: (result) => resultLocation(result.item.path, path),
    role: () => view.listing.role,
    // 改名、搬移、刪除完再找一次：只在還是同一個搜尋時（使用者可能已經換了資料夾或清掉搜尋）。
    rerun: () => {
      if (view?.search === search) searchHere(search.query);
    },
    onClear: () => {
      view.filterInput.value = "";
      view.filter = "";
      endSearchHere();
    },
  });
}

/** 被分享的人在最上層找：每個資料夾分享各找一次，檔案分享直接比對名稱，結果合在一起。 */
async function searchEverywhere(spaces, query, { isCurrent, results, note, onClear }) {
  const rerun = () => {
    if (isCurrent()) searchEverywhere(spaces, query, { isCurrent, results, note, onClear });
  };
  let failures = [];
  const draw = (found, truncated) =>
    drawResults(results, note, {
      title: `在「${TOP_NAME}」裡找「${query}」`,
      results: found,
      truncated,
      locate: (result) => (result.item.path ? resultLocation(result.item.path, "", spaceInfo(result.space)?.name || "…") : TOP_NAME),
      role: (result) => spaceInfo(result.space)?.role,
      rerun,
      failures,
      onClear,
    });
  draw(null, false);
  const needle = query.normalize("NFC").toLocaleLowerCase();
  // 分享很多時不要一次全送：同時最多 SEARCH_PARALLEL 個，服務那邊每個都要掃磁碟。
  const replies = await settleLimited(spaces, SEARCH_PARALLEL, (space) => {
    if (space.kind !== "dir") {
      const hit = space.name.normalize("NFC").toLocaleLowerCase().includes(needle);
      return Promise.resolve({ results: hit ? [{ name: space.name, path: "", type: "file", type_name: typeName({ name: space.name, type: "file" }), share: true }] : [], truncated: false });
    }
    return api.request("GET", searchUrl(space.id, "", query));
  });
  if (!isCurrent()) return;
  let found = [];
  let truncated = false;
  failures = [];
  replies.forEach((reply, index) => {
    if (reply.status === "rejected") {
      failures.push({ space: spaces[index], error: reply.reason });
      return;
    }
    truncated ||= Boolean(reply.value.truncated);
    for (const item of reply.value.results) found.push({ space: spaces[index].id, item });
  });
  if (failures.length === spaces.length && failures.length) {
    onClear();
    actionFailed(failures[0].error, "搜尋");
    return;
  }
  // 淺的先列（跨分享也一樣），總共最多 SEARCH_LIMIT 筆。sort 是穩定的：同一層照原本的順序。
  found.sort((a, b) => splitPath(a.item.path).length - splitPath(b.item.path).length);
  if (found.length > SEARCH_LIMIT) {
    found = found.slice(0, SEARCH_LIMIT);
    truncated = true;
  }
  draw(found, truncated);
}

/** 跟 Promise.allSettled 一樣（結果照原本的順序），但同時最多跑 limit 個。 */
export async function settleLimited(items, limit, run) {
  const replies = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      try {
        replies[index] = { status: "fulfilled", value: await run(items[index]) };
      } catch (reason) {
        replies[index] = { status: "rejected", reason };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return replies;
}

/** 畫搜尋結果：上面一行標題與「清除搜尋」，清單每列是名稱與所在位置。 */
function drawResults(rows, note, { title, results, truncated, locate, role, rerun, failures = [], onClear }) {
  clear(note).append(
    h("span", { class: "search-title", text: results ? `${title}：${results.length} 筆` : `${title}…` }),
    button({ icon: "close", text: "清除搜尋", onclick: onClear }),
  );
  note.hidden = false;
  clear(rows);
  if (!results) {
    rows.append(h("li", { class: "list-empty" }, h("p", { text: "搜尋中…" })));
    return;
  }
  if (!results.length) rows.append(h("li", { class: "list-empty" }, icon("search", "big"), h("p", { text: "找不到名稱含有這段文字的項目" })));
  for (const result of results) rows.append(resultRow(result, locate(result), results, role(result), rerun));
  if (truncated) rows.append(h("li", { class: "list-empty search-more" }, h("p", { text: SEARCH_TRUNCATED })));
  for (const { space, error } of failures) {
    rows.append(h("li", { class: "list-empty search-more search-failed" }, h("p", { text: `「${space.name}」沒找成：${api.describeError(error)}` })));
  }
}

function resultRow(result, location, results, role, rerun) {
  const { space, item } = result;
  const isDir = item.type === "dir";
  const kind = typeName(item);
  const typeIcon = isDir ? icon("folder", "type-dir") : icon(kindIcon(item.preview), `type-${item.preview || "file"}`);
  const text = h("span", { class: "row-text" }, h("span", { class: "row-name", text: item.name, title: item.name }), h("span", { class: "row-where", text: location, title: location }));
  // 同一個空間的檔案可以在預覽裡左右切換；分享的檔案本身（最上層找到的）直接打開它的頁面。
  const files = results.filter((other) => other.space === space && other.item.type === "file" && !other.item.share);
  const showPreview = () =>
    openPreview({
      space,
      files: files.map((other) => other.item),
      index: Math.max(0, files.indexOf(result)),
      onDownload: (file) => download(space, file.path),
    });
  const main =
    isDir || item.share
      ? h("a", { class: "row-main", href: hrefFor(routeFor(space, item.path)) }, typeIcon, text)
      : h("button", { type: "button", class: "row-main", onclick: showPreview }, typeIcon, text);
  const more = button({ icon: "more", label: `「${item.name}」的動作`, kind: "icon row-more" });
  more.setAttribute("aria-haspopup", "menu");
  const itemsFor = () => {
    const items = [];
    if (isDir) {
      items.push({ icon: "folder", text: "打開", onclick: () => ctx.navigate(routeFor(space, item.path)) });
      // 分享的起點本身（最上層找到的分享）沒有上一層可以打包，不給下載。
      if (item.path) items.push({ icon: "download", text: "下載", onclick: () => downloadFolder(space, item.path) });
      items.push({ icon: "info", text: "資料夾資訊", onclick: () => folderInfo(space, item, item.path) });
    } else if (item.share) {
      items.push({ icon: "eye", text: "打開", onclick: () => ctx.navigate(routeFor(space, "")) });
    } else {
      items.push({ icon: "eye", text: "預覽", onclick: showPreview });
      items.push({ icon: "download", text: "下載", onclick: () => download(space, item.path) });
    }
    if (item.path) items.push({ icon: "folder", text: "打開所在資料夾", onclick: () => ctx.navigate(routeFor(space, parentPath(item.path))) });
    // 分享的起點本身（最上層找到的分享）不能改名、搬移、刪除。
    if (item.path) items.push(...organizeItems(space, item, item.path, role, rerun));
    return items;
  };
  more.addEventListener("click", (event) => {
    event.stopPropagation();
    showMenu(more, itemsFor());
  });
  const li = h(
    "li",
    { class: `row ${isDir ? "is-dir" : "is-file"}` },
    main,
    h("span", { class: "row-type", text: kind, title: kind }),
    h("span", { class: "row-mtime", text: formatTime(item.mtime) }),
    h("span", { class: "row-size", text: isDir || item.size === undefined ? "—" : formatBytes(item.size) }),
    more,
  );
  rowMenu(li, more, itemsFor);
  return li;
}

/** 有滑鼠的裝置（電腦）：在一列上按右鍵，打開跟那一列 ⋮ 一樣的選單。 */
const fineMouse = window.matchMedia?.("(hover: hover) and (pointer: fine)");

/**
 * 手機不攔（iOS 長按不送這個事件；Android 長按會送，攔了會蓋掉長按連結的系統選單），照舊用 ⋮。
 * Shift＋右鍵照樣是瀏覽器的選單（例如要「在新分頁開啟」）。用鍵盤的選單鍵打開時沒有滑鼠位置：開在 ⋮ 旁邊。
 */
function rowMenu(li, more, itemsFor) {
  li.addEventListener("contextmenu", (event) => {
    if (event.shiftKey || !fineMouse?.matches) return;
    event.preventDefault();
    const fromKeyboard = event.clientX === 0 && event.clientY === 0;
    showMenu(more, itemsFor(), fromKeyboard ? {} : { at: { x: event.clientX, y: event.clientY } });
  });
}

function preview(files, index) {
  const { space, path } = view;
  openPreview({
    space,
    files: files.map((entry) => ({ ...entry, path: joinPath(path, entry.name) })),
    index: Math.max(0, index),
    onDownload: (file) => download(space, file.path),
  });
}

// ---------------------------------------------------------------- 單一檔案（分享或連結的是一個檔案）

function renderFile(space, path, listing) {
  fileCleanup();
  thumbs.reset();
  const writable = canWrite(listing.role) && ctx.mode() === "user";
  const stage = h("div", { class: "file-stage" });
  const replaceInput = h("input", { type: "file", hidden: true });
  const actions = h("div", { class: "actions" }, button({ icon: "download", text: "下載", kind: "primary", onclick: () => download(space, path) }));
  if (writable) actions.append(button({ icon: "upload", text: "上傳新版本", onclick: () => replaceInput.click() }));
  const section = h(
    "section",
    { class: "browser file-view" },
    h("div", { class: "toolbar" }, crumbsFor(space, path), actions),
    h(
      "div",
      { class: "file-card" },
      icon(kindIcon(listing.preview), `type-${listing.preview || "file"} big`),
      h(
        "div",
        { class: "file-card-text" },
        h("h1", { class: "file-name", text: listing.name }),
        h("p", { class: "muted", text: [formatBytes(listing.size), formatTime(listing.mtime), ROLE_NAMES[listing.role]].filter(Boolean).join(" · ") }),
      ),
    ),
    stage,
    replaceInput,
  );
  view = { space, path, listing, filter: "" };
  clear(ctx.main).append(section);
  replaceInput.addEventListener("change", async () => {
    const [file] = replaceInput.files;
    replaceInput.value = "";
    if (!file) return;
    const ok = await confirmDialog({
      title: "上傳新版本",
      message: `用「${file.name}」取代「${listing.name}」？檔名維持「${listing.name}」，舊的檔案會移到阿舍雲的垃圾桶。`,
      confirm: "取代",
    });
    if (ok) uploads.enqueue(space, [{ file, path, name: listing.name }], { overwrite: true });
  });
  fileCleanup = renderPreview(stage, { space, file: { ...listing, path }, onDownload: () => download(space, path) });
}

// ---------------------------------------------------------------- 動作

/** 複製一個項目的網址（#item=<代號>）：誰打開都照他自己的權限算，所以可以直接給任何看得到它的人。 */
async function copyAddress(space, entryPath) {
  let item;
  try {
    ({ item } = await api.request("POST", api.spaceUrl(space, "item", entryPath)));
  } catch (error) {
    actionFailed(error, "複製網址");
    return;
  }
  const url = `${location.origin}${location.pathname}#item=${encodeURIComponent(item)}`;
  try {
    await navigator.clipboard.writeText(url);
    toast("已複製網址", { kind: "success" });
  } catch {
    toast(`沒辦法自動複製，請手動複製這個網址：${url}`, { kind: "info", timeout: 15000 });
  }
}

function actionFailed(error, what) {
  if (error instanceof api.OfflineError) {
    toast(`${what}失敗：阿舍雲現在不在線上`, { kind: "error" });
    ctx.onOffline(false);
    return;
  }
  if (error instanceof api.ApiError && (error.status === 401 || error.code === "link_invalid")) {
    ctx.reboot();
    return;
  }
  toast(`${what}失敗：${api.describeError(error)}`, { kind: "error" });
  if (error instanceof api.ApiError && error.status === 404) refresh();
}

/** 下載：先換一張 60 秒內有效、只能用一次的下載票，再讓瀏覽器去下載（登入憑證不放進網址）。
 * iPhone、iPad 上的圖片與影片改成存進照片（見 saveToPhotos）；其他裝置照舊下載成檔案。 */
export async function download(space, path) {
  const name = baseName(path) || "檔案";
  const type = photoShareType(name, shareEnvironment());
  if (type && (await saveToPhotos(space, path, name, type))) return;
  const url = await downloadTicket(space, path);
  if (url) startDownload(url, name);
}

/** 換下載票，回傳網址；失敗時已經提示過，回傳 null。 */
async function downloadTicket(space, path) {
  let ticket;
  try {
    ticket = await api.request("POST", `/web/v1/spaces/${encodeURIComponent(space)}/tickets`, { json: { path } });
  } catch (error) {
    actionFailed(error, "下載");
    return null;
  }
  if (typeof ticket?.url !== "string" || !ticket.url.startsWith("/web/v1/download/")) {
    toast("下載失敗：阿舍雲給的下載連結格式不對", { kind: "error" });
    return null;
  }
  return ticket.url;
}

// ---------------------------------------------------------------- 手機：存進相簿

// 只有 iPhone、iPad 需要：Safari 下載的檔案會進「檔案」App，不會進「照片」。圖片與影片改成：
// 先整個抓下來，再用系統的分享選單（navigator.share）交出去，使用者選「儲存影像」／「儲存影片」就進照片。
// 分享選單一定要在使用者點擊的當下叫出來，所以抓好之後跳一個對話框，按「存到相簿」時才呼叫。
// Android 不走這條：一般下載會存進「下載」資料夾，相簿 App 會自己列出來（跟長按圖片的「下載圖片」同一個地方），
// 而且有些相簿（例如三星）的分享選單沒有「存到相簿」，繞一圈反而存不進去。
const PHOTO_TYPES = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  heif: "image/heif",
  mp4: "video/mp4",
  mov: "video/quicktime",
  m4v: "video/x-m4v",
};

/** 整個放進記憶體再交給分享選單：太大的影片照舊下載成檔案，不讓手機的瀏覽器被撐爆。 */
export const PHOTO_SHARE_LIMIT = 300 * 1024 * 1024;

/** 這台裝置的情況：是不是 iPhone、iPad（iPadOS 的 Safari 會自稱 Mac，靠觸控點數分辨），以及瀏覽器能不能分享這種檔案。 */
function shareEnvironment() {
  const agent = typeof navigator === "object" ? navigator.userAgent || "" : "";
  return {
    apple: /\biP(hone|ad|od)\b/.test(agent) || (agent.includes("Macintosh") && navigator.maxTouchPoints > 1),
    canShare: (type, name) => {
      try {
        return typeof navigator.canShare === "function" && navigator.canShare({ files: [new File([], name, { type })] });
      } catch {
        return false;
      }
    },
  };
}

/** 要存進相簿的話回傳檔案的 MIME 類型，不然回傳 null（照舊下載成檔案）。 */
export function photoShareType(name, env) {
  const dot = String(name).lastIndexOf(".");
  const type = dot > 0 ? PHOTO_TYPES[String(name).slice(dot + 1).toLowerCase()] : undefined;
  if (!type || !env.apple) return null;
  return env.canShare(type, name) ? type : null;
}

/** 抓下來、問一次、交給分享選單。回傳 false 表示要改用一般的下載（例如檔案太大）；其他情況（含失敗）回傳 true。 */
async function saveToPhotos(space, path, name, type) {
  const url = await downloadTicket(space, path);
  if (!url) return true;
  const progress = toast(`正在下載「${name}」…`, { timeout: 0 });
  const controller = new AbortController();
  let blob;
  try {
    const response = await fetch(api.apiUrl(url), { referrerPolicy: "no-referrer", signal: controller.signal });
    if (!response.ok) throw await api.toError(response);
    const length = Number(response.headers.get("Content-Length") || 0);
    if (length > PHOTO_SHARE_LIMIT) {
      controller.abort();
      progress.close();
      return false;
    }
    blob = await response.blob();
  } catch (error) {
    progress.close();
    actionFailed(error, "下載");
    return true;
  }
  progress.close();
  const file = new File([blob], name, { type });
  const video = type.startsWith("video/");
  await actionDialog({
    title: `「${name}」下載好了`,
    message: `按「存到相簿」，在跳出來的選單裡選「${video ? "儲存影片" : "儲存影像"}」就會存進相簿。`,
    action: "存到相簿",
    run: () => {
      navigator.share({ files: [file] }).catch((error) => {
        if (error?.name === "AbortError") return; // 使用者關掉分享選單
        toast(`沒有存進相簿：${error?.message || error}。可以再按一次下載試試。`, { kind: "error", timeout: 10000 });
      });
    },
  });
  return true;
}

export const DOWNLOAD_MAYBE_FAILED = "下載可能沒有開始（下載連結失效或被瀏覽器擋下）。沒看到檔案的話，請再按一次下載。";

/**
 * 用看不見的 iframe 去下載：服務回的是「存成檔案」，頁面本身不會換掉，上傳到一半也不受影響。
 * 每次一個新的 iframe：同一個 iframe 換網址會取消上一個還沒開始的下載。
 * 存成檔案時 iframe 不會載入任何頁面；服務回錯誤（JSON）時 iframe 會載入那個回應而觸發 load，
 * 這時提示下載可能沒開始（iframe 是別的網域，讀不到內容，只知道「載入了一頁」）。
 */
function startDownload(url, name) {
  openFrame(api.apiUrl(url));
  toast(`開始下載「${name}」`);
}

function defaultOpenFrame(src) {
  const frame = h("iframe", { class: "download-frame", title: "下載", hidden: true, referrerpolicy: "no-referrer", src });
  frame.addEventListener("load", () => toast(DOWNLOAD_MAYBE_FAILED, { kind: "error", timeout: 10000 }), { once: true });
  document.body.append(frame);
  setTimeout(() => frame.remove(), 120_000);
}

let openFrame = defaultOpenFrame;

/** 測試用：換掉真的開 iframe 的那一步（不要真的連到服務）；不給就換回來。 */
export function useDownloadOpener(opener = null) {
  openFrame = opener || defaultOpenFrame;
}

const ARCHIVE_POLL_MS = 1000;
let archiveJob = null; // 正在打包（一次一個，跟服務一樣）

/** 下載選取的項目：只有一個檔案就直接下載，否則請服務打包成 zip，好了再下載。 */
async function downloadSelected() {
  if (!view || view.deleting) return;
  const { space, path, listing } = view;
  const chosen = listing.entries.filter((entry) => view.selected.has(entry.name));
  if (!chosen.length) return;
  if (chosen.length === 1 && chosen[0].type === "file") {
    clearSelection();
    download(space, joinPath(path, chosen[0].name));
    return;
  }
  const zipName = `${path ? baseName(path) : spaceInfo(space)?.name || "阿舍雲"}.zip`;
  await downloadArchive(space, path, chosen.map((entry) => entry.name), zipName, clearSelection);
}

/** 下載一個資料夾（選單的「下載」）：請服務打包成「資料夾名稱.zip」，跟選取多項的下載同一套。 */
function downloadFolder(space, folderPath) {
  const name = baseName(folderPath);
  return downloadArchive(space, parentPath(folderPath), [name], `${name}.zip`);
}

/** 請服務把 base 底下的 names 打包成 zip，好了再下載；started 在服務接受之後呼叫。 */
async function downloadArchive(space, base, names, zipName, started = () => {}) {
  if (archiveJob) {
    toast("已經有一個在打包了，等它好了再試", { kind: "info" });
    return;
  }
  archiveJob = { space, path: base };
  const progress = toast(names.length === 1 ? `準備打包「${names[0]}」…` : `準備打包 ${names.length} 個項目…`, { timeout: 0 });
  try {
    const { id } = await api.request("POST", `/web/v1/spaces/${encodeURIComponent(space)}/archives`, {
      json: { base, names },
    });
    started();
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, ARCHIVE_POLL_MS));
      const state = await api.request("GET", `/web/v1/archives/${encodeURIComponent(id)}`);
      if (state.state === "ready") break;
      if (state.state !== "building") throw new Error(state.error || "打包失敗，請再試一次");
      const percent = state.total ? Math.floor((state.done / state.total) * 100) : 0;
      progress.update(`打包中 ${percent}%（${formatBytes(state.done)} / ${formatBytes(state.total)}）`);
    }
    const ticket = await api.request("POST", `/web/v1/archives/${encodeURIComponent(id)}/ticket`);
    if (typeof ticket?.url !== "string" || !ticket.url.startsWith("/web/v1/download/")) throw new Error("阿舍雲給的下載連結格式不對");
    progress.close();
    startDownload(ticket.url, ticket.name || zipName); // 檔名由服務決定；舊的服務沒有給，才用這裡算的
  } catch (error) {
    progress.close();
    if (error instanceof api.ApiError && error.code === "archive_too_large") {
      toast(archiveTooLarge(error), { kind: "error", timeout: 10000 });
    } else if (error instanceof api.ApiError && error.status === 404) {
      // 服務重新啟動過，或做好太久沒拿：打包已經不在了。
      toast("打包已經不在了（阿舍雲可能重新啟動過），請重新選取再下載", { kind: "error", timeout: 10000 });
    } else {
      actionFailed(error, "打包下載");
    }
  } finally {
    archiveJob = null;
  }
}

/** 413 archive_too_large：「上限 X，這次選了 Y」。 */
export function archiveTooLarge(error) {
  const limit = error.details?.limit;
  const size = error.details?.size;
  if (Number.isFinite(limit) && Number.isFinite(size)) {
    return `選的東西太大，沒有打包：網頁一次最多下載 ${formatBytes(limit)}（壓縮前），這次選了 ${formatBytes(size)}。請少選一些，或用阿舍雲端硬碟 App 下載。`;
  }
  return `選的東西太大，沒有打包：${error.message}`;
}

async function makeFolder() {
  const { space, path } = view;
  const name = await promptDialog({ title: "新資料夾", label: "名稱", value: "", confirm: "建立", validate: (value) => nameProblem(normalizeName(value.trim())) });
  if (name === null) return;
  const cleaned = normalizeName(name.trim());
  try {
    const reply = await api.request("POST", `/web/v1/spaces/${encodeURIComponent(space)}/folders`, { json: { path: joinPath(path, cleaned) } });
    toast(reply.created ? `已建立「${cleaned}」` : `「${cleaned}」已經存在`, { kind: reply.created ? "success" : "info" });
    refresh();
  } catch (error) {
    actionFailed(error, "建立資料夾");
  }
}

/** 改名、移到、刪除（可以編輯的人）。after：做完之後（清單是重新整理，搜尋結果是再找一次）。 */
function organizeItems(space, entry, entryPath, role, after = refresh) {
  if (!canWrite(role)) return [];
  return [
    null,
    { icon: "edit", text: "改名", onclick: () => renameEntry(space, entry, entryPath, after) },
    { icon: "move", text: "移到…", onclick: () => moveEntry(space, entry, entryPath, after) },
    null,
    { icon: "trash", text: "刪除", danger: true, onclick: () => deleteEntry(space, entry, entryPath, role, after) },
  ];
}

async function renameEntry(space, entry, entryPath, after) {
  const name = await promptDialog({
    title: "改名",
    label: "新的名稱",
    value: entry.name,
    confirm: "改名",
    select: entry.type === "dir" ? undefined : stemLength(entry.name),
    validate: (value) => nameProblem(normalizeName(value.trim())),
  });
  if (name === null) return;
  const cleaned = normalizeName(name.trim());
  if (cleaned === entry.name) return;
  try {
    await api.request("POST", `/web/v1/spaces/${encodeURIComponent(space)}/rename`, { json: { path: entryPath, name: cleaned } });
    toast(`已改名為「${cleaned}」`, { kind: "success" });
    after();
  } catch (error) {
    actionFailed(error, "改名");
  }
}

async function moveEntry(space, entry, entryPath, after) {
  const path = parentPath(entryPath);
  const isDir = entry.type === "dir";
  const target = await folderPicker({
    title: `把「${entry.name}」移到…`,
    rootName: spaceInfo(space)?.name || "最上層",
    start: path,
    load: async (folder) => {
      const listing = await api.request("GET", api.spaceUrl(space, "entries", folder));
      return sortEntries(listing.entries, { key: "name", dir: 1 })
        .filter((item) => item.type === "dir")
        .map((item) => item.name);
    },
    disallow: (folder) => {
      if (folder === path) return "已經在這個資料夾裡了";
      if (isDir && (folder === entryPath || folder.startsWith(`${entryPath}/`))) return "不能把資料夾搬進它自己裡面";
      return null;
    },
  });
  if (target === null) return;
  try {
    await api.request("POST", `/web/v1/spaces/${encodeURIComponent(space)}/move`, { json: { path: entryPath, to: target } });
    toast(`已把「${entry.name}」移到「${target || spaceInfo(space)?.name || "最上層"}」`, { kind: "success" });
    after();
  } catch (error) {
    actionFailed(error, "移動");
  }
}

async function deleteEntry(space, entry, entryPath, role, after) {
  const what = entry.type === "dir" ? "資料夾（連同裡面所有的東西）" : "檔案";
  const owner = role === "owner";
  const ok = await confirmDialog({
    title: `刪除「${entry.name}」？`,
    message: `這個${what}會移到阿舍雲的垃圾桶，${owner ? "可以在阿舍雲管理的「垃圾桶」救回" : "擁有者救得回來"}。`,
    confirm: "刪除",
    danger: true,
  });
  if (!ok) return;
  try {
    await api.request("DELETE", api.spaceUrl(space, "entries", entryPath));
    toast(`已把「${entry.name}」移到垃圾桶`, { kind: "success" });
    after();
  } catch (error) {
    actionFailed(error, "刪除");
  }
}

// ---------------------------------------------------------------- 上傳

async function queueUploads(files, emptyDirs = []) {
  if (!view?.listing) return;
  const { space, path, listing } = view;
  if (!canWrite(listing.role)) return;
  const items = files;
  // 檔案的上層資料夾由服務順便建；空的資料夾沒有檔案帶著，要自己建。
  for (const dir of emptyDirs) {
    try {
      await api.request("POST", `/web/v1/spaces/${encodeURIComponent(space)}/folders`, { json: { path: joinPath(path, ...splitPath(dir).map(normalizeName)) } });
    } catch (error) {
      actionFailed(error, `建立資料夾「${dir}」`);
    }
  }
  if (emptyDirs.length && !items.length) refresh();
  uploads.enqueue(
    space,
    items.map((item) => ({ file: item.file, path: joinPath(path, ...splitPath(item.rel).map(normalizeName)) })),
    { batch: uploadBatch(path, items) },
  );
}

/**
 * 上傳的是資料夾時，整批記成一筆活動紀錄：全部在同一個資料夾裡就用那個資料夾，
 * 一次放進好幾個資料夾（或資料夾加散的檔案）就用目前這一層。只有散的檔案時照舊每個一筆。
 */
export function uploadBatch(path, items) {
  const tops = new Set();
  let folder = false;
  for (const item of items) {
    const parts = splitPath(item.rel).map(normalizeName);
    if (parts.length > 1) folder = true;
    tops.add(parts.length > 1 ? parts[0] : "");
  }
  if (!folder) return null;
  const [only] = tops;
  const root = tops.size === 1 && only ? joinPath(path, only) : path;
  return { id: crypto.randomUUID(), root };
}

function enableDrop(section, overlay) {
  let depth = 0;
  const hasFiles = (event) => [...(event.dataTransfer?.types || [])].includes("Files");
  section.addEventListener("dragenter", (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    depth += 1;
    overlay.hidden = false;
  });
  section.addEventListener("dragover", (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  });
  section.addEventListener("dragleave", () => {
    depth = Math.max(0, depth - 1);
    if (!depth) overlay.hidden = true;
  });
  section.addEventListener("drop", async (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    depth = 0;
    overlay.hidden = true;
    let dropped;
    try {
      dropped = await uploads.readDrop(event.dataTransfer);
    } catch (error) {
      toast(`讀不到拖進來的檔案：${error.message}`, { kind: "error" });
      return;
    }
    const withFiles = new Set();
    for (const item of dropped.files) {
      const parts = splitPath(item.rel);
      for (let index = 1; index < parts.length; index += 1) withFiles.add(parts.slice(0, index).join("/"));
    }
    // 沒有檔案的資料夾（例如空的子資料夾）另外建；有檔案的，上傳時服務會順便建。
    const emptyDirs = dropped.dirs.filter((dir) => !withFiles.has(dir) && !dropped.dirs.some((other) => other.startsWith(`${dir}/`)));
    queueUploads(dropped.files, emptyDirs);
  });
}
