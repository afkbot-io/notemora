import { useEffect, useRef, useState } from "react";
import { z } from "zod/mini";
import { message, request } from "./api";
import {
  DIFF_PARAM,
  SITE_VERSION_PARAM,
  splitSiteTarget,
} from "./site-version";
import { usePageSync } from "./page-sync";
import { VersionDiff } from "./VersionDiff";
import { Icon } from "./Icon";
import { Notice } from "./ui";

/** Передаёт только цветовую тему из кабинета в изолированный виджет. */
function sendTheme(event: React.SyntheticEvent<HTMLIFrameElement>) {
  event.currentTarget.contentWindow?.postMessage(
    { type: "notemora:theme", theme: document.documentElement.dataset.theme },
    "*",
  );
}

const openSchema = z.object({
  url: z.url(),
  name: z.string(),
  target: z.optional(z.string()),
  projectId: z.optional(z.string()),
  version: z.optional(z.int().check(z.positive())),
  latestVersion: z.optional(z.int().check(z.positive())),
  versions: z._default(
    z.array(
      z.object({
        version: z.int().check(z.positive()),
        publishedAt: z.string(),
      }),
    ),
    [],
  ),
});
const routeEvent = z.object({
  type: z.literal("notemora:site-route"),
  path: z.string().check(z.maxLength(2048)),
});

type Access =
  | { kind: "loading" }
  | { kind: "error"; detail: string }
  | { kind: "open"; view: z.infer<typeof openSchema> };

type View = z.infer<typeof openSchema>;
function previousVersion(view: View) {
  const version = view.version;
  if (!version || !view.projectId) return;
  return view.versions.find((row) => row.version === version - 1)?.version;
}

/** На узких экранах показываем один снимок с подсветкой вместо двух панелей. */
function useCompactViewer() {
  const [compact, setCompact] = useState(
    () => matchMedia("(max-width: 760px)").matches,
  );
  useEffect(() => {
    const media = matchMedia("(max-width: 760px)");
    const change = () => setCompact(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  return compact;
}

export function SiteViewer({
  siteId,
  target,
}: {
  siteId: string;
  target: string;
}) {
  const [access, setAccess] = useState<Access>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState(false);
  const [delayed, setDelayed] = useState(false);
  const iframe = useRef<HTMLIFrameElement>(null);
  const initial = useRef(splitSiteTarget(target));
  const currentTarget = useRef(initial.current.target);
  const pinnedVersion = useRef(initial.current.version);
  const compareButton = useRef<HTMLButtonElement>(null);
  const compact = useCompactViewer();
  const openPrevious = useRef(initial.current.previous);
  const [tools, setTools] = useState<HTMLDivElement | null>(null);
  const diffPosition = useRef(0);
  const [diff, setDiff] = useState(false);
  const [compare, setCompare] = useState<{ version: number; target: string }>();
  const [primaryRevision, setPrimaryRevision] = useState(0);
  const {
    fromLeft,
    secondary,
    route,
    synchronize,
    loaded,
    error: syncError,
    reading,
  } = usePageSync(iframe, compare, setCompare, async (target, signal) => {
    if (access.kind !== "open" || !access.view.version)
      throw new Error("Версия недоступна");
    const view = await openComparison(
      siteId,
      { version: access.view.version, target },
      signal,
    );
    if (signal.aborted) return;
    setPrimaryRevision((value) => value + 1);
    setAccess({ kind: "open", view });
  });
  const [showOther, setShowOther] = useState(false);
  const [switching, setSwitching] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void request("/site-access/sandbox", openSchema, {
      method: "POST",
      body: {
        siteId,
        target: currentTarget.current,
        ...(pinnedVersion.current !== null && {
          version: pinnedVersion.current,
        }),
      },
      signal: controller.signal,
    })
      .then((view) => {
        if (controller.signal.aborted) return;
        if (new URL(view.url).origin !== location.origin)
          throw new Error("Сайт находится на другом домене.");
        setReady(false);
        setDelayed(false);
        if (openPrevious.current) {
          openPrevious.current = false;
          const previous = previousVersion(view);
          if (previous) {
            setCompare({
              version: previous,
              target: comparisonTarget(currentTarget.current),
            });
            setDiff(true);
          }
        }
        setAccess({ kind: "open", view });
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setAccess({ kind: "error", detail: message(error) });
      })
      .finally(() => {
        if (!controller.signal.aborted) setSwitching(false);
      });
    return () => controller.abort();
  }, [siteId, attempt]);

  useEffect(() => {
    function receive(event: MessageEvent) {
      if (
        event.origin !== "null" ||
        (event.source !== iframe.current?.contentWindow &&
          event.source !== secondary.current?.contentWindow)
      )
        return;
      const result = routeEvent.safeParse(event.data);
      if (!result.success || !result.data.path.startsWith("/")) return;
      let next: URL;
      try {
        next = new URL(result.data.path, location.origin);
      } catch {
        return;
      }
      if (
        next.origin !== location.origin ||
        next.pathname.startsWith("/__notemora/")
      )
        return;
      next.search = next.search
        .slice(1)
        .split("&")
        .filter((part) => {
          const key = new URLSearchParams(part).keys().next().value;
          return (
            key !== "__notemora_view" &&
            key !== "__notemora_thread" &&
            key !== DIFF_PARAM &&
            key !== SITE_VERSION_PARAM
          );
        })
        .join("&");
      if (event.source === secondary.current?.contentWindow) {
        route.current = next.pathname + next.search + next.hash;
        return;
      }
      currentTarget.current = next.pathname + next.search + next.hash;
      setReady(true);
      if (pinnedVersion.current !== null)
        next.search +=
          (next.search ? "&" : "?") +
          SITE_VERSION_PARAM +
          "=" +
          pinnedVersion.current;
      const path = `/sites/${siteId}${next.pathname}${next.search}${next.hash}`;
      if (location.pathname + location.search + location.hash !== path)
        history.replaceState(null, "", path);
    }
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [siteId]);

  useEffect(() => {
    if (access.kind !== "open" || ready) return;
    const timer = window.setTimeout(() => setDelayed(true), 8000);
    return () => window.clearTimeout(timer);
  }, [access, ready]);

  function retry() {
    setAccess({ kind: "loading" });
    setReady(false);
    setDelayed(false);
    setAttempt((value) => value + 1);
  }

  function chooseVersion(version: number) {
    const url = new URL(currentTarget.current, location.origin);
    if (url.searchParams.has("__notemora_thread")) {
      url.searchParams.delete("__notemora_thread");
      currentTarget.current = url.pathname + url.search + url.hash;
    }
    pinnedVersion.current = version;
    setSwitching(true);
    setAttempt((value) => value + 1);
  }

  if (access.kind === "loading")
    return (
      <main className="loading-page" role="status">
        Загружаем сайт…
      </main>
    );

  if (access.kind === "error")
    return (
      <main className="authorize-box">
        <h1>Сайт недоступен</h1>
        <Notice>{access.detail}</Notice>
        <div className="inline-actions">
          <button onClick={retry}>Повторить</button>
          <a href="/sites">К списку сайтов</a>
        </div>
      </main>
    );

  const previous = previousVersion(access.view);
  const direction = syncDirection(
    fromLeft,
    compare?.version,
    access.view.version,
  );
  const mobileDiff = compact && diff;
  return (
    <main
      className={
        compare
          ? "published-site-viewer comparing " +
            (diff ? "show-diff" : showOther ? "show-other" : "show-primary")
          : "published-site-viewer"
      }
    >
      {!compare && access.view.version !== undefined && (
        <div className="published-site-version">
          <select
            aria-label="Версия сайта"
            value={
              switching
                ? (pinnedVersion.current ?? access.view.version)
                : access.view.version
            }
            onChange={(event) => chooseVersion(Number(event.target.value))}
            disabled={switching || access.view.versions.length < 2}
          >
            {access.view.versions.map(({ version }) => (
              <option key={version} value={version}>
                Версия {version}
                {version === access.view.latestVersion ? " · текущая" : ""}
              </option>
            ))}
          </select>
          {(compact ? !!previous : access.view.versions.length > 1) && (
            <button
              ref={compareButton}
              aria-label={
                compact ? "Различия с v" + previous : "Сравнить версии"
              }
              disabled={switching}
              onClick={() => {
                const other =
                  previous ??
                  access.view.versions.find(
                    (row) => row.version !== access.view.version,
                  )?.version;
                if (!other) return;
                setShowOther(false);
                diffPosition.current = 0;
                setDiff(compact);
                setCompare({
                  version: other,
                  target: comparisonTarget(currentTarget.current),
                });
              }}
            >
              {compact ? "Различия с v" + previous : "Сравнить"}
            </button>
          )}
        </div>
      )}
      {compare && (
        <header className="compare-controls">
          {mobileDiff && <strong>Различия</strong>}
          <select
            autoFocus={!mobileDiff}
            aria-label="Сравнить с версией"
            value={compare.version}
            onChange={(event) => {
              setCompare({
                version: Number(event.target.value),
                target: comparisonTarget(currentTarget.current),
              });
              setShowOther(true);
            }}
          >
            {access.view.versions
              .filter((row) => row.version !== access.view.version)
              .map((row) => (
                <option key={row.version} value={row.version}>
                  {diff
                    ? "v" + row.version
                    : "Версия " +
                      row.version +
                      " · " +
                      new Date(row.publishedAt).toLocaleDateString("ru-RU")}
                </option>
              ))}
          </select>
          {!mobileDiff && (
            <>
              <button
                className="compare-mobile"
                aria-label={"Показать версию " + compare.version}
                aria-pressed={showOther}
                onClick={() => setShowOther(true)}
              >
                v{compare.version}
              </button>
              <button
                className="compare-mobile"
                aria-label={"Показать версию " + access.view.version}
                aria-pressed={!showOther}
                onClick={() => setShowOther(false)}
              >
                v{access.view.version}
              </button>
              <button
                className="repeat-route"
                title={"Перенести страницу и прокрутку · " + direction}
                disabled={reading}
                onClick={() =>
                  synchronize(comparisonTarget(currentTarget.current))
                }
              >
                Синхронизировать страницы <span>{direction}</span>
              </button>
              {syncError && !diff && (
                <span role="alert">
                  Не удалось синхронизировать страницы. Повторите попытку.
                </span>
              )}
              {access.view.projectId && (
                <button
                  className="diff-toggle"
                  aria-pressed={diff}
                  title={
                    diff
                      ? "Вернуться к интерактивным страницам"
                      : "Подсветить изменения на новой версии"
                  }
                  onClick={() => setDiff(!diff)}
                >
                  Различия
                </button>
              )}
              {diff && <div className="diff-slot" ref={setTools} />}
              <strong className="compare-label">
                Основная · версия {access.view.version}
              </strong>
            </>
          )}
          <button
            autoFocus={mobileDiff}
            aria-label="Закрыть сравнение"
            onClick={() => {
              setDiff(false);
              setCompare(undefined);
              requestAnimationFrame(() => compareButton.current?.focus());
            }}
          >
            <Icon name="close" />
          </button>
        </header>
      )}
      {diff && compare && access.view.version && access.view.projectId && (
        <VersionDiff
          site={siteId}
          project={access.view.projectId}
          left={compare.version}
          right={access.view.version}
          compact={compact}
          tools={tools}
          position={diffPosition}
          key={"diff-" + compare.version}
        />
      )}
      {compare && (
        <ComparisonPane
          key={compare.version}
          siteId={siteId}
          comparison={compare}
          frameRef={secondary}
          loaded={loaded}
        />
      )}
      {(!ready || switching) && (
        <div
          className={
            delayed ? "published-site-status" : "published-site-status busy"
          }
          role="status"
        >
          {delayed ? (
            <>
              <span>Сайт не загрузился.</span>{" "}
              <button onClick={retry}>Повторить</button>
            </>
          ) : switching ? (
            "Открываем версию…"
          ) : (
            "Загружаем сайт…"
          )}
        </div>
      )}
      <iframe
        onLoad={(event) => {
          sendTheme(event);
          loaded(event.currentTarget);
        }}
        ref={iframe}
        key={primaryRevision + ":" + access.view.url}
        src={access.view.url}
        className="primary-view"
        title={compare ? "Версия " + access.view.version : access.view.name}
        sandbox="allow-scripts allow-forms allow-popups allow-downloads"
        referrerPolicy="no-referrer"
      />
    </main>
  );
}

function comparisonTarget(path: string) {
  const url = new URL(path, location.origin);
  if (url.searchParams.has("__notemora_thread"))
    url.searchParams.delete("__notemora_thread");
  return url.pathname + url.search + url.hash;
}

function syncDirection(fromLeft: boolean, left?: number, right?: number) {
  if (!left || !right) return "";
  const direction = fromLeft ? [left, right] : [right, left];
  return "v" + direction.join(" → v");
}

async function openComparison(
  siteId: string,
  comparison: { version: number; target: string },
  signal: AbortSignal,
) {
  const result = await request("/site-access/sandbox", openSchema, {
    method: "POST",
    body: { siteId, ...comparison },
    signal,
  });
  if (
    new URL(result.url).origin !== location.origin ||
    result.version !== comparison.version
  )
    throw new Error("Сборка не совпадает с выбранной версией.");
  return result;
}

function ComparisonPane({
  siteId,
  comparison,
  frameRef,
  loaded,
}: {
  frameRef: React.RefObject<HTMLIFrameElement | null>;
  loaded: (frame: HTMLIFrameElement) => void;
  siteId: string;
  comparison: { version: number; target: string };
}) {
  const [view, setView] = useState<z.infer<typeof openSchema>>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    setView(undefined);
    void openComparison(siteId, comparison, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setView(result);
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(message(reason));
      });
    return () => controller.abort();
  }, [siteId, comparison, attempt]);
  return (
    <section className="compare-pane" aria-label="Сравниваемая сборка">
      {error ? (
        <div>
          <Notice>{error}</Notice>
          <button onClick={() => setAttempt(attempt + 1)}>Повторить</button>
        </div>
      ) : !view ? (
        <p className="busy" role="status">
          Открываем версию…
        </p>
      ) : (
        <>
          {view.target === "/" && comparison.target !== "/" && (
            <p role="status">Страница отсутствует. Открыта главная.</p>
          )}
          <iframe
            ref={frameRef}
            onLoad={(event) => {
              sendTheme(event);
              loaded(event.currentTarget);
            }}
            title={"Версия " + comparison.version}
            src={view.url}
            sandbox="allow-scripts allow-forms allow-popups allow-downloads"
            referrerPolicy="no-referrer"
          />
        </>
      )}
    </section>
  );
}
