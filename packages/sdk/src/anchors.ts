import type { ReviewAnchor } from "./contracts";

const clips = /^(auto|scroll|hidden|clip)$/;
const shadowBoundary = " >>> ";
const maxSelectorLength = 1500;

/** Уточняет попадание в открытых Shadow DOM, не меняя стили сайта. */
export function elementAt(x: number, y: number): Element | null {
  let node = document.elementFromPoint(x, y);
  while (node?.shadowRoot && !node.hasAttribute("data-review-widget")) {
    const root: ShadowRoot = node.shadowRoot;
    const inner: Element | null = root.elementFromPoint(x, y);
    if (!inner || inner.getRootNode() !== root) break;
    node = inner;
  }
  return node;
}

export function renderedParent(node: Element): Element | null {
  return (
    node.assignedSlot ??
    node.parentElement ??
    (node.parentNode instanceof ShadowRoot ? node.parentNode.host : null)
  );
}

export function renderedChildren(node: Element): Element[] {
  if (node instanceof HTMLSlotElement) {
    const assigned = node.assignedElements();
    if (assigned.length) return assigned;
  }
  return Array.from((node.shadowRoot ?? node).children);
}

/** Читает только явную подпись/тип элемента: текст страницы и значения полей не собираются. */
export function anchorLabel(node: Element): string {
  return (
    node.getAttribute("data-review-label") ||
    ({ button: "Кнопка", a: "Ссылка", input: "Поле", img: "Изображение" }[
      node.localName
    ] ??
      `<${node.localName}>`)
  ).slice(0, 160);
}

function uniqueMatch(root: Document | ShadowRoot, selector: string) {
  const matches = root.querySelectorAll(selector);
  return matches.length === 1 ? matches.item(0) : null;
}

function stableSelector(node: Element, root: Document | ShadowRoot) {
  const id = node.getAttribute("data-review-id");
  if (!id || id.length > maxSelectorLength) return null;
  const selector = `[data-review-id="${CSS.escape(id)}"]`;
  return selector.length <= maxSelectorLength &&
    uniqueMatch(root, selector) === node
    ? { id, selector }
    : null;
}

function selectorInRoot(node: Element, root: Document | ShadowRoot) {
  if (node === document.documentElement) return "html";
  const parts: string[] = [];
  let current: Element | null = node;
  while (current && current !== document.documentElement) {
    const stable = stableSelector(current, root);
    if (stable) {
      const scoped = [stable.selector, ...parts].join(" > ");
      if (
        scoped.length <= maxSelectorLength &&
        uniqueMatch(root, scoped) === node
      )
        return scoped;
    }
    const leaf: Element = current;
    const siblings = Array.from(leaf.parentNode?.children ?? []).filter(
      (sibling) =>
        sibling.localName === leaf.localName &&
        sibling.namespaceURI === leaf.namespaceURI,
    );
    const tag = CSS.escape(leaf.localName);
    parts.unshift(
      siblings.length > 1
        ? `${tag}:nth-of-type(${siblings.indexOf(leaf) + 1})`
        : tag,
    );
    const selector = parts.join(" > ");
    if (selector.length > maxSelectorLength) {
      parts.shift();
      break;
    }
    current = leaf.parentElement;
  }
  const selector = parts.join(" > ");
  return selector && uniqueMatch(root, selector) === node ? selector : null;
}

/** Сохраняет выбранный элемент отдельно от предка и не читает текст или значения полей. */
export function anchorFor(
  node: Element,
  x: number,
  y: number,
): ReviewAnchor | null {
  const selectors: string[] = [];
  const root = node.getRootNode();
  let current = node;
  let scope: Node = root;
  while (scope instanceof Document || scope instanceof ShadowRoot) {
    const selector = selectorInRoot(current, scope);
    if (!selector) return null;
    selectors.unshift(selector);
    if (scope instanceof Document) break;
    current = scope.host;
    scope = current.getRootNode();
  }
  const selector = selectors.join(shadowBoundary);
  if (!selector || selector.length > maxSelectorLength) return null;
  const stable = root instanceof Document ? stableSelector(node, root) : null;
  const rect = node.getBoundingClientRect();
  return {
    key: stable ? "id:" + stable.id : selector,
    selector,
    label: anchorLabel(node),
    x: Math.min(1, Math.max(0, (x - rect.left) / Math.max(1, rect.width))),
    y: Math.min(1, Math.max(0, (y - rect.top) / Math.max(1, rect.height))),
  };
}

export function locate(anchor: ReviewAnchor): Element | null {
  try {
    const selectors = anchor.selector.split(shadowBoundary);
    let root: Document | ShadowRoot | null = document;
    for (const [index, selector] of selectors.entries()) {
      if (!root) return null;
      const node: Element | null = uniqueMatch(root, selector);
      if (index === selectors.length - 1) return node;
      root = node?.shadowRoot ?? null;
    }
    return null;
  } catch {
    return null;
  }
}

/** Возвращает видимую часть блока с учётом viewport и прокручиваемых предков. */
export function visibleRect(node: Element) {
  if (!node.isConnected || node.closest("[data-review-widget]")) return null;
  const visibility = getComputedStyle(node);
  if (visibility.visibility !== "visible" || visibility.display === "none")
    return null;
  const box = node.getBoundingClientRect();
  let left = Math.max(0, box.left),
    top = Math.max(0, box.top),
    right = Math.min(innerWidth, box.right),
    bottom = Math.min(innerHeight, box.bottom);
  if (right <= left || bottom <= top) return null;
  for (
    let parent = renderedParent(node);
    parent;
    parent = renderedParent(parent)
  ) {
    const style = getComputedStyle(parent);
    const clipX = clips.test(style.overflowX);
    const clipY = clips.test(style.overflowY);
    if (!clipX && !clipY) continue;
    const rect = parent.getBoundingClientRect();
    if (clipX) {
      left = Math.max(left, rect.left);
      right = Math.min(right, rect.right);
    }
    if (clipY) {
      top = Math.max(top, rect.top);
      bottom = Math.min(bottom, rect.bottom);
    }
    if (right <= left || bottom <= top) return null;
  }
  return { left, top, width: right - left, height: bottom - top };
}

/** URL без query/fragment: токены и параметры форм не становятся частью комментария. */
export function safePageUrl(value: string): string {
  const url = new URL(value);
  return url.origin + url.pathname;
}
