// 檔案清單：資料夾瀏覽、麵包屑、排序、過濾、預覽、下載、上傳，擁有者另外有建資料夾、改名、移動。
//
// 畫面上看得到哪些按鈕，照服務回的 role（owner／editor／viewer）決定；這只是外觀，
// 真正的關卡在服務：每個請求都重新檢查權限。

import * as api from "./api.js";
import { closeMenu, confirmDialog, folderPicker, promptDialog, showMenu, toast } from "./dialogs.js";
import { button, clear, h, icon } from "./dom.js";
import { baseName, formatBytes, formatTime, joinPath, nameProblem, normalizeName, parentPath, splitPath, stemLength } from "./format.js";
import { filterEntries, normalizeSort, sortEntries, toggleSort, typeName } from "./listing.js";
import { kindIcon, openPreview, renderPreview } from "./preview.js";
import * as store from "./store.js";
import * as uploads from "./upload.js";

const ROLE_NAMES = { owner: "擁有者", editor: "可以編輯", viewer: "只能檢視" };
const REFRESH_AFTER_UPLOAD_MS = 800;

let ctx = null;
let view = null; // { space, path, listing, filter, ... 畫面元素 }
let loadGeneration = 0;
let sort = normalizeSort(store.load("sort"));
let fileCleanup = () => {};
let refreshTimer = null;

/**
 * ctx：main（放畫面的元素）、mode()（"user"／"link"）、spaces()、linkCode()、navigate(route)、
 * onOffline()（連不到）、reboot()（身分可能變了：重新登入、分享被收回）。
 */
export function init(context) {
  ctx = context;
}

export function current() {
  return view ? { space: view.space, path: view.path } : null;
}

export function forget() {
  view = null;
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
  const list = h("ul", { class: "rows" });
  for (const space of spaces) {
    list.append(
      h(
        "li",
        { class: "row" },
        h(
          "a",
          { class: "row-main", href: hrefFor({ space: space.id, path: "" }) },
          icon(space.kind === "dir" ? "folder" : "file", space.kind === "dir" ? "type-dir" : "type-file"),
          h("span", { class: "row-text" }, h("span", { class: "row-name", text: space.name }), h("span", { class: "row-sub", text: ROLE_NAMES[space.role] || "" })),
        ),
        h("span", { class: "row-role", text: ROLE_NAMES[space.role] || "" }),
      ),
    );
  }
  clear(ctx.main).append(
    h(
      "section",
      { class: "browser" },
      h("div", { class: "toolbar" }, h("nav", { class: "crumbs", "aria-label": "目前的位置" }, h("span", { class: "crumb current", text: TOP_NAME }))),
      h("p", { class: "muted intro", text: "這些是別人用阿舍雲分享給你的檔案與資料夾。" }),
      h("div", { class: "list shares" }, list),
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
    showLoadError(error, space, path, quiet && sameLocation);
    return;
  }
  // 慢的回應不能蓋掉之後才打開的位置（使用者可能已經點進別的資料夾了）。
  if (generation !== loadGeneration) return;
  const filter = sameLocation ? view.filter : "";
  if (listing.type === "dir") renderFolder(space, path, listing, filter);
  else renderFile(space, path, listing);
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

function showLoadError(error, space, path, keepList) {
  if (error instanceof api.OfflineError) {
    // 頂端的橫幅負責說明與重試，連回來時重新整理這個位置；清單的地方只寫一句話。
    ctx.onOffline(false);
    if (keepList) return;
  } else if (error instanceof api.ApiError && (error.status === 401 || error.code === "link_invalid")) {
    ctx.reboot();
    return;
  } else if (error instanceof api.ApiError && error.status === 403 && ctx.mode() === "user") {
    toast(error.message, { kind: "error" });
    ctx.reboot(); // 分享可能剛被收回：重新拿一次能看的項目
    return;
  }
  if (keepList) {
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

function renderFolder(space, path, listing, filter) {
  fileCleanup();
  fileCleanup = () => {};
  const role = listing.role;
  const writable = canWrite(role);
  const rows = h("ul", { class: "rows" });
  const filterInput = h("input", {
    class: "input filter",
    type: "search",
    placeholder: "在這個資料夾裡找",
    "aria-label": "在這個資料夾裡找名稱",
    autocomplete: "off",
  });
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
  actions.append(button({ icon: "refresh", label: "重新整理", kind: "icon", onclick: () => refresh({ quiet: false }) }));

  const head = h("div", { class: "list-head", role: "presentation" });
  const here = path ? baseName(path) : spaceInfo(space)?.name || "這裡";
  const overlay = h("div", { class: "drop-overlay", hidden: true }, icon("upload", "big"), h("p", { text: `放開就上傳到「${here}」` }));
  const section = h(
    "section",
    { class: "browser" },
    h("div", { class: "toolbar" }, crumbsFor(space, path), actions),
    role !== "owner" ? h("p", { class: "role-note" }, icon(role === "editor" ? "edit" : "eye"), h("span", { text: roleNote(role, listing.quota) })) : null,
    h("div", { class: "list" }, head, rows),
    overlay,
    fileInput,
    folderInput,
  );
  view = { space, path, listing, filter, rows, head, section, filterInput };
  clear(ctx.main).append(section);

  filterInput.addEventListener("input", () => {
    view.filter = filterInput.value;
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
  drawHead();
  drawRows();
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
  clear(head).append(
    column("name", "名稱"),
    column("type", "類型"),
    column("mtime", "修改時間"),
    column("size", "大小"),
    h("span", { class: "col col-more" }),
  );
}

function visibleEntries() {
  return sortEntries(filterEntries(view.listing.entries, view.filter), sort);
}

function drawRows() {
  const { rows, listing, space, path } = view;
  closeMenu();
  clear(rows);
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
    return;
  }
  if (!entries.length) {
    rows.append(h("li", { class: "list-empty" }, h("p", { text: `沒有名稱含有「${view.filter.trim()}」的項目` })));
    return;
  }
  const files = entries.filter((entry) => entry.type === "file");
  for (const entry of entries) {
    const entryPath = joinPath(path, entry.name);
    const isDir = entry.type === "dir";
    // 手機上欄位放不下：類型、時間、大小放在名稱下面那一行。
    const kind = typeName(entry);
    const meta = isDir ? `${kind} · ${formatTime(entry.mtime)}` : `${kind} · ${formatTime(entry.mtime)} · ${formatBytes(entry.size)}`;
    const typeIcon = isDir ? icon("folder", "type-dir") : icon(kindIcon(entry.preview), `type-${entry.preview || "file"}`);
    const text = h("span", { class: "row-text" }, h("span", { class: "row-name", text: entry.name, title: entry.name }), h("span", { class: "row-sub", text: meta }));
    const main = isDir
      ? h("a", { class: "row-main", href: hrefFor(routeFor(space, entryPath)) }, typeIcon, text)
      : h("button", { type: "button", class: "row-main", onclick: () => preview(files, files.indexOf(entry)) }, typeIcon, text);
    const more = button({ icon: "more", label: `「${entry.name}」的動作`, kind: "icon row-more" });
    more.setAttribute("aria-haspopup", "menu");
    more.addEventListener("click", (event) => {
      event.stopPropagation();
      showMenu(more, menuFor(entry, entryPath, files));
    });
    rows.append(
      h(
        "li",
        { class: `row ${isDir ? "is-dir" : "is-file"}` },
        main,
        h("span", { class: "row-type", text: kind, title: kind }),
        h("span", { class: "row-mtime", text: formatTime(entry.mtime) }),
        h("span", { class: "row-size", text: isDir ? "—" : formatBytes(entry.size) }),
        more,
      ),
    );
  }
}

function menuFor(entry, entryPath, files) {
  const { space, listing } = view;
  const role = listing.role;
  const items = [];
  if (entry.type === "dir") {
    items.push({ icon: "folder", text: "打開", onclick: () => ctx.navigate(routeFor(space, entryPath)) });
  } else {
    items.push({ icon: "eye", text: "預覽", onclick: () => preview(files, files.indexOf(entry)) });
    items.push({ icon: "download", text: "下載", onclick: () => download(space, entryPath) });
  }
  // 清單裡的項目都在分享的起點底下，所以可以編輯的人都能改名、搬移、刪除（起點本身不會出現在清單裡）。
  if (canWrite(role)) {
    items.push(null);
    items.push({ icon: "edit", text: "改名", onclick: () => renameEntry(entry, entryPath) });
    items.push({ icon: "move", text: "移到…", onclick: () => moveEntry(entry, entryPath) });
    items.push(null);
    items.push({ icon: "trash", text: "刪除", danger: true, onclick: () => deleteEntry(entry, entryPath) });
  }
  return items;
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

/** 下載：先換一張 60 秒內有效、只能用一次的下載票，再讓瀏覽器去下載（登入憑證不放進網址）。 */
export async function download(space, path) {
  let ticket;
  try {
    ticket = await api.request("POST", `/web/v1/spaces/${encodeURIComponent(space)}/tickets`, { json: { path } });
  } catch (error) {
    actionFailed(error, "下載");
    return;
  }
  if (typeof ticket?.url !== "string" || !ticket.url.startsWith("/web/v1/download/")) {
    toast("下載失敗：阿舍雲給的下載連結格式不對", { kind: "error" });
    return;
  }
  // 用看不見的 iframe 去下載：服務回的是「存成檔案」，頁面本身不會換掉，上傳到一半也不受影響。
  // 每次一個新的 iframe：同一個 iframe 換網址會取消上一個還沒開始的下載。
  const frame = h("iframe", { class: "download-frame", title: "下載", hidden: true, referrerpolicy: "no-referrer", src: api.apiUrl(ticket.url) });
  document.body.append(frame);
  setTimeout(() => frame.remove(), 120_000);
  toast(`開始下載「${baseName(path) || "檔案"}」`);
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

async function renameEntry(entry, entryPath) {
  const { space } = view;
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
    refresh();
  } catch (error) {
    actionFailed(error, "改名");
  }
}

async function moveEntry(entry, entryPath) {
  const { space, path } = view;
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
    refresh();
  } catch (error) {
    actionFailed(error, "移動");
  }
}

async function deleteEntry(entry, entryPath) {
  const { space, listing } = view;
  const what = entry.type === "dir" ? "資料夾（連同裡面所有的東西）" : "檔案";
  const owner = listing.role === "owner";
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
    refresh();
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
  );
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
