// Small helpers over the DOM. Text always goes in as text: nothing here or in the screens turns a string into markup.

const SVG = "http://www.w3.org/2000/svg";

export function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);

  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;

    if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
    else if (name === "class") node.className = value;
    else if (name === "value" || name === "checked") node[name] = value;
    else node.setAttribute(name, value === true ? "" : value);
  }

  node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

export function icon(name) {
  const svg = document.createElementNS(SVG, "svg");
  const use = document.createElementNS(SVG, "use");

  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

export function button(label, onclick, { kind = "", name, ...props } = {}) {
  return h("button", { type: "button", class: `button ${kind}`.trim(), onclick, ...props }, name ? icon(name) : null, label);
}

// A button that is only a picture: its name is for the tooltip and for screen readers.
export const iconButton = (name, label, onclick) => h("button", { type: "button", class: "icon-button", title: label, "aria-label": label, onclick }, icon(name));

export function field(label, control, hint) {
  // Inside a <label> a click on the caption or beside the chips would press the first chip.
  return h(control.getAttribute("role") === "group" ? "div" : "label", { class: "field" }, h("span", { class: "field-label" }, label), control, hint ? h("span", { class: "hint" }, hint) : null);
}

// A row of buttons of which one is pressed. `onpick` gets the value; the caller redraws with `set`.
export function choices(label, items, onpick, { value } = {}) {
  const buttons = items.map((item) => h("button", { type: "button", class: "chip", title: item.hint, onclick: () => {
    set(item.value);
    onpick(item.value);
  } }, item.label));
  const node = h("div", { class: "chips", role: "group", "aria-label": label }, buttons);

  function set(next) {
    buttons.forEach((entry, index) => entry.setAttribute("aria-pressed", String(items[index].value === next)));
  }

  set(value);
  return Object.assign(node, { set });
}

export const replace = (node, ...children) => node.replaceChildren(...children.flat().filter(Boolean));
