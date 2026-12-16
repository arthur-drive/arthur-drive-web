// 對話框、選單與提示訊息。對話框用瀏覽器內建的 <dialog>（showModal 會自己擋住背後的畫面、
// 把焦點留在對話框裡、按 Esc 關閉）。

import { appendChildren, button, clear, h, icon } from "./dom.js?v=1.2.0";

// ---------------------------------------------------------------- 提示訊息

/** 右下角的提示，幾秒後自己消失；點一下也會關掉。 */
/** 回傳 { update(文字), close() }：timeout 給 0 時一直顯示，用 update 改進度、做完 close。 */
export function toast(message, { kind = "info", timeout = 5000 } = {}) {
  const box = document.getElementById("toasts");
  if (!box) return { update() {}, close() {} };
  const iconName = kind === "error" ? "alert" : kind === "success" ? "check" : "info";
  const item = h(
    "div",
    { class: `toast toast-${kind}`, role: kind === "error" ? "alert" : "status" },
    icon(iconName),
    h("span", { text: message }),
  );
  const close = () => item.remove();
  item.addEventListener("click", close);
  box.append(item);
  if (timeout > 0) setTimeout(close, timeout);
  return {
    update(text) {
      item.querySelector("span").textContent = text;
    },
    close,
  };
}

// ---------------------------------------------------------------- 對話框

let dialogCount = 0;

/** 對話框裡元素的 id：同時開兩個對話框（例如移動到一半要重新登入）時不會撞名。 */
function dialogIds() {
  dialogCount += 1;
  return { title: `dialog-${dialogCount}-title`, message: `dialog-${dialogCount}-message`, input: `dialog-${dialogCount}-input`, check: `dialog-${dialogCount}-check` };
}

function openDialog({ ids, title, describedBy, content, actions, onSubmit, className = "" }) {
  return new Promise((resolve) => {
    let settled = false;
    const form = h("form", { class: "dialog-form", novalidate: true });
    const dialog = h(
      "dialog",
      { class: `dialog ${className}`.trim(), "aria-labelledby": ids.title, "aria-describedby": describedBy },
      form,
    );
    const finish = (value) => {
      if (settled) return;
      settled = true;
      dialog.close();
      dialog.remove();
      resolve(value);
    };
    // content 可以是一個元素或一組（含 null）：用 appendChildren，原生的 append 會把陣列與 null 變成字串。
    appendChildren(form, [h("h2", { id: ids.title, class: "dialog-title", text: title }), content, h("div", { class: "dialog-actions" }, actions(finish))]);
    form.addEventListener("submit", (event) => {
      // 不讓表單真的送出（頁面的 Content-Security-Policy 也不允許）：自己處理。
      event.preventDefault();
      onSubmit?.(finish);
    });
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      finish(null);
    });
    document.body.append(dialog);
    dialog.showModal();
  });
}

/** 確認：回傳 true／false。 */
export async function confirmDialog({ title, message, confirm = "確定", cancel = "取消", danger = false }) {
  const ids = dialogIds();
  const result = await openDialog({
    ids,
    title,
    describedBy: ids.message,
    content: h("p", { id: ids.message, class: "dialog-message", text: message }),
    actions: (finish) => [
      button({ text: cancel, onclick: () => finish(false) }),
      button({ text: confirm, kind: danger ? "danger" : "primary", type: "submit" }),
    ],
    onSubmit: (finish) => finish(true),
  });
  return result === true;
}

/**
 * 只有一個動作的對話框：按下去的當下（還在使用者點擊裡）呼叫 run()，再關掉對話框。
 * 給一定要在使用者點擊當下呼叫的瀏覽器功能用（例如 navigator.share）：等對話框關掉、Promise 回來再呼叫，
 * 有的瀏覽器會當成不是使用者要的而拒絕。回傳 true（按了動作）／false（取消）。
 */
export async function actionDialog({ title, message, action, run, cancel = "取消" }) {
  const ids = dialogIds();
  const result = await openDialog({
    ids,
    title,
    describedBy: ids.message,
    content: h("p", { id: ids.message, class: "dialog-message", text: message }),
    actions: (finish) => [
      button({ text: cancel, onclick: () => finish(false) }),
      button({
        text: action,
        kind: "primary",
        onclick: () => {
          run();
          finish(true);
        },
      }),
    ],
  });
  return result === true;
}

/**
 * 輸入一段文字（新資料夾、改名）。validate(value) 回傳錯誤訊息或 null。
 * select：開啟時選取的字數（改名時只選檔名、不選副檔名）。回傳輸入的文字，取消時回傳 null。
 */
export function promptDialog({ title, label, value = "", confirm = "確定", validate, select }) {
  const ids = dialogIds();
  const input = h("input", { class: "input", type: "text", id: ids.input, autocomplete: "off", spellcheck: "false" });
  input.value = value;
  const problem = h("p", { class: "field-problem", id: ids.message, "aria-live": "polite" });
  const check = () => {
    const message = validate ? validate(input.value) : null;
    problem.textContent = message || "";
    input.setAttribute("aria-invalid", message ? "true" : "false");
    return !message;
  };
  input.addEventListener("input", () => {
    if (problem.textContent) check();
  });
  const opened = openDialog({
    ids,
    title,
    describedBy: ids.message,
    content: h("div", { class: "field" }, h("label", { for: ids.input, text: label }), input, problem),
    actions: (finish) => [button({ text: "取消", onclick: () => finish(null) }), button({ text: confirm, kind: "primary", type: "submit" })],
    onSubmit: (finish) => {
      if (check()) finish(input.value);
    },
  });
  requestAnimationFrame(() => {
    input.focus();
    input.setSelectionRange(0, select ?? input.value.length);
  });
  return opened;
}

/**
 * 一張資訊表（資料夾資訊）。rows：[[標題, 文字或元素]]；元素之後可以再改內容（例如「計算中…」換成結果）。
 * 按「關閉」或 Esc 關掉。
 */
export function infoDialog({ title, rows }) {
  const ids = dialogIds();
  const list = h("dl", { class: "info-list", id: ids.message });
  for (const [label, value] of rows) {
    list.append(h("dt", { text: label }), value instanceof Node ? value : h("dd", { text: value }));
  }
  return openDialog({
    ids,
    title,
    describedBy: ids.message,
    content: list,
    actions: (finish) => [button({ text: "關閉", kind: "primary", type: "submit" })],
    onSubmit: (finish) => finish(true),
  });
}

/**
 * 幾個選項擇一（例如同名的檔案要覆蓋還是略過）。remember 有給的話多一個「之後都這樣」的勾選框。
 * 回傳 { value, remember }，取消時回傳 null。
 */
export function choiceDialog({ title, message, choices, remember }) {
  const ids = dialogIds();
  const box = remember ? h("input", { type: "checkbox", id: ids.check }) : null;
  return openDialog({
    ids,
    title,
    describedBy: ids.message,
    content: [
      h("p", { id: ids.message, class: "dialog-message", text: message }),
      remember ? h("label", { class: "check", for: ids.check }, box, h("span", { text: remember })) : null,
    ],
    actions: (finish) =>
      choices.map((choice) =>
        button({
          text: choice.label,
          kind: choice.primary ? "primary" : choice.danger ? "danger" : "",
          onclick: () => finish({ value: choice.value, remember: Boolean(box?.checked) }),
        }),
      ),
  });
}

/**
 * 選一個資料夾（移動用）。load(path) 回傳那個資料夾底下的子資料夾名稱；
 * disallow(path) 回傳不能選的原因或 null（例如不能搬進自己裡面）。回傳選到的路徑，取消時回傳 null。
 */
export function folderPicker({ title, rootName, start = "", load, disallow, confirm = "移到這裡" }) {
  let current = start;
  let generation = 0;
  const crumbs = h("nav", { class: "picker-crumbs", "aria-label": "目前的位置" });
  const list = h("ul", { class: "picker-list", role: "listbox", "aria-label": "子資料夾" });
  const problem = h("p", { class: "field-problem", "aria-live": "polite" });
  let confirmButton;

  async function show(path) {
    const mine = ++generation;
    current = path;
    clear(crumbs);
    const segments = path ? path.split("/") : [];
    const parts = [{ name: rootName, path: "" }, ...segments.map((name, index) => ({ name, path: segments.slice(0, index + 1).join("/") }))];
    parts.forEach((part, index) => {
      if (index > 0) crumbs.append(icon("chevron-right", "crumb-sep"));
      if (index === parts.length - 1) crumbs.append(h("span", { class: "crumb current", text: part.name }));
      else crumbs.append(h("button", { type: "button", class: "crumb", text: part.name, onclick: () => show(part.path) }));
    });
    clear(list).append(h("li", { class: "picker-empty", text: "載入中…" }));
    const reason = disallow?.(path) || "";
    problem.textContent = reason;
    if (confirmButton) confirmButton.disabled = Boolean(reason);
    let names;
    try {
      names = await load(path);
    } catch (error) {
      if (mine !== generation) return;
      clear(list).append(h("li", { class: "picker-empty", text: error?.message || "讀不到這個資料夾" }));
      return;
    }
    if (mine !== generation) return;
    clear(list);
    if (!names.length) list.append(h("li", { class: "picker-empty", text: "沒有子資料夾" }));
    for (const name of names) {
      const child = path ? `${path}/${name}` : name;
      list.append(
        h(
          "li",
          {},
          h("button", { type: "button", class: "picker-item", onclick: () => show(child) }, icon("folder", "type-dir"), h("span", { text: name }), icon("chevron-right")),
        ),
      );
    }
  }

  const opened = openDialog({
    ids: dialogIds(),
    title,
    className: "dialog-picker",
    content: [crumbs, list, problem],
    actions: (finish) => {
      confirmButton = button({ text: confirm, kind: "primary", type: "submit" });
      return [button({ text: "取消", onclick: () => finish(null) }), confirmButton];
    },
    onSubmit: (finish) => {
      if (!disallow?.(current)) finish(current);
    },
  });
  show(start);
  return opened;
}

// ---------------------------------------------------------------- 選單

let openMenu = null;

export function closeMenu() {
  if (!openMenu) return;
  const { menu, anchor, cleanup } = openMenu;
  openMenu = null;
  cleanup();
  menu.remove();
  anchor.setAttribute("aria-expanded", "false");
}

/**
 * 在 anchor 旁邊打開一個選單。items：[{ icon, text, onclick, danger }]，null 代表分隔線。
 * at：{ x, y }（右鍵的位置，視窗座標）就開在那裡；這時再按一次同一列不是「關掉」，而是在新的位置重開。
 */
export function showMenu(anchor, items, { at = null } = {}) {
  const reopen = !at && openMenu?.anchor === anchor;
  closeMenu();
  if (reopen) return; // 再按一次同一個按鈕：關掉
  const menu = h("div", { class: "menu", role: "menu" });
  for (const item of items) {
    if (!item) {
      menu.append(h("div", { class: "menu-sep", role: "separator" }));
      continue;
    }
    menu.append(
      h(
        "button",
        {
          type: "button",
          role: "menuitem",
          class: `menu-item ${item.danger ? "danger" : ""}`.trim(),
          onclick: (event) => {
            event.stopPropagation();
            closeMenu();
            item.onclick();
          },
        },
        item.icon ? icon(item.icon) : null,
        h("span", { text: item.text }),
      ),
    );
  }
  document.body.append(menu);
  const rect = at ? { left: at.x, right: at.x, top: at.y, bottom: at.y } : anchor.getBoundingClientRect();
  const width = menu.offsetWidth;
  const height = menu.offsetHeight;
  // 開在按鈕旁時右緣對齊按鈕；開在滑鼠的位置時左上角在滑鼠那裡。都不超出視窗。
  const left = Math.max(8, Math.min(at ? rect.left : rect.right - width, window.innerWidth - width - 8));
  const below = rect.bottom + 4 + height <= window.innerHeight - 8;
  menu.style.setProperty("left", `${left + window.scrollX}px`);
  menu.style.setProperty("top", `${(below ? rect.bottom + 4 : Math.max(8, rect.top - height - 4)) + window.scrollY}px`);
  anchor.setAttribute("aria-expanded", "true");

  const onPointer = (event) => {
    if (!menu.contains(event.target) && !anchor.contains(event.target)) closeMenu();
  };
  const onKey = (event) => {
    if (event.key === "Escape") {
      closeMenu();
      anchor.focus();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const buttons = [...menu.querySelectorAll(".menu-item")];
      const index = buttons.indexOf(document.activeElement);
      const next = event.key === "ArrowDown" ? (index + 1) % buttons.length : (index - 1 + buttons.length) % buttons.length;
      buttons[next]?.focus();
    }
  };
  const onScroll = () => closeMenu();
  document.addEventListener("pointerdown", onPointer, true);
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("resize", onScroll);
  window.addEventListener("scroll", onScroll, true);
  openMenu = {
    menu,
    anchor,
    cleanup: () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", onScroll);
      window.removeEventListener("scroll", onScroll, true);
    },
  };
  menu.querySelector(".menu-item")?.focus();
}
