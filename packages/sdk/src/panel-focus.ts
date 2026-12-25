/** После обновления панели возвращает фокус и весь выделенный диапазон. */
export function rememberPanelFocus(shadow: ShadowRoot) {
  const focused = shadow.activeElement;
  const focusName =
    focused instanceof HTMLElement ? focused.dataset.focus : undefined;
  const selection =
    focused instanceof HTMLTextAreaElement ||
    focused instanceof HTMLInputElement
      ? {
          start: focused.selectionStart,
          end: focused.selectionEnd,
          direction: focused.selectionDirection,
        }
      : null;
  return () => {
    if (focusName) {
      const next = shadow.querySelector(
        `[data-focus="${CSS.escape(focusName)}"]`,
      );
      if (
        next instanceof HTMLButtonElement &&
        (next.classList.contains("comment-mark") ||
          focusName === "show-block") &&
        !next.disabled
      ) {
        next.focus({ preventScroll: true });
      } else if (
        (next instanceof HTMLInputElement ||
          next instanceof HTMLTextAreaElement) &&
        !next.disabled
      ) {
        next.focus({ preventScroll: true });
        if (selection)
          next.setSelectionRange(
            selection.start,
            selection.end,
            selection.direction ?? undefined,
          );
      }
    }
  };
}
