import { element, action, icon } from "./widget-elements";

/** Кнопки сохраняют доступные имена и состояние независимо от остальной панели. */
export function widgetToolbar({
  active,
  picking,
  panel,
  session,
  count,
  toggle,
  pick,
}: {
  active: boolean;
  picking: boolean;
  panel: boolean;
  session: boolean;
  count: number;
  toggle: () => void;
  pick: () => void;
}) {
  const toolbar = element("div", "", "toolbar");
  toolbar.setAttribute("role", "toolbar");
  toolbar.setAttribute("aria-label", "Режим комментариев");
  const commentsLabel = "Комментарии" + (session ? " · " + count : "");
  const commentsButton = action(
    "Комментарии",
    toggle,
    active && !picking ? "primary" : "",
  );
  commentsButton.prepend(icon("comment"));
  commentsButton.setAttribute("aria-label", commentsLabel);
  commentsButton.setAttribute("aria-pressed", String(active));
  commentsButton.setAttribute("aria-expanded", String(panel && !picking));
  if (session) commentsButton.append(element("span", String(count), "count"));
  toolbar.append(commentsButton);
  if (active && session) {
    const picker = action(
      picking ? "Отменить выбор" : "Выбрать блок",
      pick,
      picking ? "primary" : "",
    );
    picker.prepend(icon(picking ? "close" : "target"));
    picker.setAttribute(
      "aria-label",
      picking ? "Отменить выбор" : "Выбрать блок · C",
    );
    picker.setAttribute("aria-pressed", String(picking));
    picker.setAttribute("aria-keyshortcuts", "C");
    if (!picking) {
      const shortcut = element("kbd", "C");
      shortcut.setAttribute("aria-hidden", "true");
      picker.append(shortcut);
    }
    toolbar.append(picker);
  }
  return toolbar;
}
