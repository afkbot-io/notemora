import { useEffect, useState } from "react";
type InstallRequest = Event & { prompt: () => Promise<void> };
let install: InstallRequest | undefined;
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  install = event as InstallRequest;
  window.dispatchEvent(new Event("notemora-install"));
});

/** Применяет локальную тему до первого кадра кабинета. */
export function setTheme(theme: "light" | "dark") {
  document.documentElement.dataset.theme = theme;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", theme === "dark" ? "#11151d" : "#f5f7fb");
  try {
    localStorage.setItem("notemora.theme", theme);
  } catch {
    /* Недоступно в приватном режиме. */
  }
}
export function Appearance() {
  const [theme, update] = useState(document.documentElement.dataset.theme);
  const [available, setAvailable] = useState(Boolean(install));
  useEffect(() => {
    const refresh = () => setAvailable(Boolean(install));
    window.addEventListener("notemora-install", refresh);
    return () => window.removeEventListener("notemora-install", refresh);
  }, []);
  return (
    <div className="project-settings">
      <section className="workspace-card">
        <h2>Тема кабинета</h2>
        <div className="theme-options">
          {(["light", "dark"] as const).map((value) => (
            <button
              key={value}
              aria-pressed={theme === value}
              onClick={() => {
                setTheme(value);
                update(value);
              }}
            >
              <span className={"swatch " + value} aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
              {value === "light" ? "Светлая" : "Тёмная"}
            </button>
          ))}
        </div>
        <p className="muted">
          Выбор сохраняется в этом браузере. Цвета самих прототипов не меняются.
        </p>
      </section>
      <section className="workspace-card">
        <h2>Установить Notemora</h2>
        {available ? (
          <button
            className="primary"
            onClick={async () => {
              await install?.prompt();
              install = undefined;
              setAvailable(false);
            }}
          >
            Установить приложение
          </button>
        ) : (
          <p>
            В меню браузера выберите «Установить приложение» или «На экран
            Домой». Для работы нужен интернет.
          </p>
        )}
      </section>
    </div>
  );
}
