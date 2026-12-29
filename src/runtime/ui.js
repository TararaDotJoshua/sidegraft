// Interface parts plugins share: toasts, header buttons and floating panels.

/** Makes an element. Props: class, style (an object), onClick and the like, and any attribute. */
export function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (name === "class") element.className = value;
    else if (name === "style" && typeof value === "object") for (const [key, v] of Object.entries(value)) key in element.style ? (element.style[key] = v) : element.style.setProperty(key, v);
    else if (name.startsWith("on") && typeof value === "function") element.addEventListener(name.slice(2).toLowerCase(), value);
    else if (["value", "checked", "disabled", "textContent"].includes(name)) element[name] = value;
    else element.setAttribute(name, value === true ? "" : String(value));
  }
  element.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return element;
}

/**
 * T3 Code floats its own buttons over the end of the header, and keeps room for them with
 * padding on the header's content. The bar moves into that content's end and keeps the same room.
 */
function keepClear(header, bar) {
  const place = () => {
    if (!bar.isConnected) return observer.disconnect();
    const room = bar.previousElementSibling ? getComputedStyle(bar.previousElementSibling).paddingInlineEnd : "0px";
    bar.style.setProperty("--sidegraft-room", room || "0px");
  };
  const observer = new ResizeObserver(place);
  observer.observe(header);
  place();
}

export function createUi({ watcher, selectors }) {
  let toasts = null;

  function toast(message, { action, onAction, duration = 5000 } = {}) {
    if (!toasts?.isConnected) {
      toasts = h("div", { class: "sidegraft-toasts", role: "status" });
      document.body.append(toasts);
    }
    const close = () => box.remove();
    const box = h("div", { class: "sidegraft-toast" }, h("span", {}, String(message)),
      action && h("button", { type: "button", class: "sidegraft-button", onClick: () => { close(); onAction?.(); } }, action),
      h("button", { type: "button", class: "sidegraft-icon-button", "aria-label": "Dismiss", onClick: close }, "×"));
    toasts.append(box);
    if (duration) setTimeout(close, duration);
    return close;
  }

  /** A button in the header of every open thread: { update({ label, text }), remove() }. */
  function headerButton({ owner, label, text, onClick }) {
    const buttons = new Set();
    const paint = (button) => {
      button.title = label;
      button.setAttribute("aria-label", label);
      button.replaceChildren(text ?? label);
    };
    const remove = watcher.watch({
      owner,
      selector: selectors.header,
      mount(header) {
        let bar = header.querySelector(":scope > .sidegraft-header-actions");
        if (!bar) {
          bar = h("div", { class: "sidegraft-header-actions" });
          header.append(bar);
          keepClear(header, bar);
        }
        const button = h("button", { type: "button", class: "sidegraft-icon-button", onClick });
        paint(button);
        bar.append(button);
        buttons.add(button);
        return () => {
          buttons.delete(button);
          button.remove();
          if (!bar.childElementCount) bar.remove();
        };
      },
    });
    return {
      remove,
      update(next) {
        label = next.label ?? label;
        text = next.text ?? text;
        buttons.forEach(paint);
      },
    };
  }

  /** A small floating panel. `render(body)` fills it, and may return a cleanup. */
  function panel({ title, render, onClose }) {
    const body = h("div", { class: "sidegraft-panel-body" });
    let cleanup = null;
    let open = true;
    const close = () => {
      if (!open) return;
      open = false;
      cleanup?.();
      box.remove();
      onClose?.();
    };
    const box = h("section", { class: "sidegraft-panel", role: "dialog", "aria-label": title, onKeydown: (event) => { if (event.key === "Escape") { event.stopPropagation(); close(); } } },
      h("header", {}, h("strong", {}, title), h("button", { type: "button", class: "sidegraft-icon-button", "aria-label": `Close ${title}`, onClick: close }, "×")), body);
    document.body.append(box);
    const result = render(body);
    if (typeof result === "function") cleanup = result;
    return close;
  }

  return { toast, headerButton, panel };
}
