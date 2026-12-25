const paths = {
  single: "M5 3h14v18H5z",
  split: "M2 4h20v16H2zM12 4v16",
  highlight: "M9 4H3v5m12-5h6v5M3 15v5h6m12-5v5h-6M9 12h6",
  overlay: "M8 16H3V3h13v5M8 8h13v13H8z",
  refresh: "M20 10a8 8 0 1 0-2 8M20 4v6h-6",
  add: "M12 5v14M5 12h14",
  close: "m6 6 12 12M6 18 18 6",
  exit: "M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5m5-13 5 5-5 5M9 12h11",
  down: "m6 9 6 6 6-6",
  up: "m6 15 6-6 6 6",
  right: "m9 6 6 6-6 6",
  settings:
    "M3 7h3m4 0h11M3 17h11m4 0h3M10 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm8 10a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z",
  agent: "m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16",
  threads:
    "M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-9l-6 3v-3a2 2 0 0 1-1-2V6a2 2 0 0 1 2-2ZM8 9h8m-8 4h5",
  sites:
    "M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM3 9h18M7 6.5h.2",
  work: "M3 13 7 17 15 7m-4 8 2 2 8-10",
  folder:
    "M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z",
};
/** Единая сетка для иконок. Доступное имя задаёт кнопка или ссылка. */
export function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      className="ui-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
