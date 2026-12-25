import { anchorLabel, visibleRect } from "./anchors";

export type HighlightKind = "pick" | "selected" | "reveal";

/** Рисует рамку и размещает кнопки навигации у исходной точки выбора. */
export function createHighlighter(shadow: ShadowRoot, controls: HTMLElement) {
  const layer = document.createElement("div");
  layer.className = "highlights";
  const box = document.createElement("div");
  box.className = "target-highlight";
  box.setAttribute("aria-hidden", "true");
  const caption = document.createElement("div");
  caption.className = "target-caption";
  const label = document.createElement("div");
  label.className = "target-label";
  label.setAttribute("aria-hidden", "true");
  box.hidden = caption.hidden = true;
  controls.hidden = true;
  caption.append(label, controls);
  layer.append(box, caption);
  shadow.append(layer);

  function hide() {
    box.hidden = caption.hidden = true;
    controls.hidden = true;
    delete box.dataset.reviewHighlight;
    box.className = "target-highlight";
  }

  return {
    /** Перерисовывает видимую часть блока; положение подписи ограничено viewport в CSS px. */
    show(
      node: Element,
      kind: HighlightKind,
      base?: Element | null,
      selectedLabel?: string,
    ) {
      const rect = visibleRect(node);
      if (!rect) return hide();
      if (box.dataset.reviewHighlight !== kind) {
        box.className = `target-highlight target-highlight--${kind}`;
        box.dataset.reviewHighlight = kind;
      }
      box.hidden = caption.hidden = false;
      const picking = kind === "pick";
      controls.hidden = !picking;
      caption.classList.toggle("target-caption--pick", picking);
      box.style.cssText = `left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px;`;
      const text = selectedLabel ?? anchorLabel(node);
      if (label.textContent !== text) label.textContent = text;
      const { width, height } = caption.getBoundingClientRect();
      const position = (picking && base && visibleRect(base)) || rect;
      const left = Math.max(8, Math.min(innerWidth - width - 8, position.left));
      const top = Math.max(
        8,
        Math.min(
          innerHeight - height - 8,
          position.top >= height + 8
            ? position.top - height
            : position.top + position.height,
        ),
      );
      caption.style.cssText = `left:${left}px;top:${top}px;`;
    },
    isPickerControl(event: Event) {
      return !controls.hidden && event.composedPath().includes(caption);
    },
    hide,
    destroy() {
      layer.remove();
    },
  };
}
