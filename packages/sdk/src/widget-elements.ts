/** Базовые элементы виджета используют текстовые узлы для недоверенных подписей. */
export const element = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text = "",
  className = "",
) => {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
};
export const action = (text: string, callback: () => void, className = "") => {
  const node = element("button", text, className);
  node.type = "button";
  node.addEventListener("click", callback);
  return node;
};
const iconPaths = {
  comment:
    "M19 14a3 3 0 0 1-3 3H9l-5 4V6a3 3 0 0 1 3-3h9a3 3 0 0 1 3 3Z M8 8h7 M8 12h5",
  target:
    "M8 3H4a1 1 0 0 0-1 1v4 M16 3h4a1 1 0 0 1 1 1v4 M21 16v4a1 1 0 0 1-1 1h-4 M8 21H4a1 1 0 0 1-1-1v-4 M12 8v8 M8 12h8",
  close: "m6 6 12 12 M18 6 6 18",
  back: "m10 5-7 7 7 7 M3 12h18",
  up: "m6 15 6-6 6 6",
  down: "m6 9 6 6 6-6",
  check: "m5 12 4 4L19 6",
  logout: "M9 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4 M13 8l4 4-4 4 M8 12h13",
};
export const icon = (name: keyof typeof iconPaths) => {
  const node = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  node.setAttribute("viewBox", "0 0 24 24");
  node.setAttribute("fill", "none");
  node.setAttribute("stroke", "currentColor");
  node.setAttribute("stroke-width", "1.8");
  node.setAttribute("stroke-linecap", "round");
  node.setAttribute("stroke-linejoin", "round");
  node.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(node.namespaceURI, "path");
  path.setAttribute("d", iconPaths[name]);
  node.append(path);
  return node;
};
