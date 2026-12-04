// 建立畫面元素的小工具。
//
// 檔名、資料夾名稱都是別人取的，所以整個網頁不用 innerHTML：文字一律放進 textContent，
// 屬性一律用 setAttribute，事件只接受函式（字串的 onclick 會被當成程式執行）。

const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * h("button", { class: "btn", onclick: fn, text: "上傳" }, child1, child2)
 * props：class、text、dataset、on* 事件（函式），其餘當成屬性；值是 true 時只放屬性名稱，
 * false／null／undefined 時不放。
 */
export function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("on")) {
      if (typeof value !== "function") throw new TypeError(`${key} 要是函式`);
      element.addEventListener(key.slice(2), value);
    } else if (key === "class") {
      element.className = value;
    } else if (key === "text") {
      element.textContent = value;
    } else if (key === "dataset") {
      Object.assign(element.dataset, value);
    } else {
      element.setAttribute(key, value === true ? "" : String(value));
    }
  }
  appendChildren(element, children);
  return element;
}

export function appendChildren(element, children) {
  for (const child of children.flat(Infinity)) {
    if (child === undefined || child === null || child === false) continue;
    element.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return element;
}

/** index.html 裡的圖示（<symbol id="i-名稱">）。 */
export function icon(name, extraClass = "") {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", `icon ${extraClass}`.trim());
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const use = document.createElementNS(SVG_NS, "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

export function clear(element) {
  element.replaceChildren();
  return element;
}

/** 按鈕：圖示＋文字。只有圖示的按鈕要給 label（螢幕閱讀器念的名稱）。 */
export function button({ icon: iconName, text, label, onclick, kind = "", type = "button", disabled = false, title }) {
  return h(
    "button",
    {
      type,
      class: `btn ${kind}`.trim(),
      onclick,
      disabled,
      title: title || (text ? undefined : label),
      "aria-label": text ? undefined : label,
    },
    iconName ? icon(iconName) : null,
    text ? h("span", { text }) : null,
  );
}
