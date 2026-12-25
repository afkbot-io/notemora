import { useEffect, useRef, useState } from "react";
import { z } from "zod/mini";
import { message, request } from "./api";
import {
  DIFF_PARAM,
  SITE_VERSION_PARAM,
  splitSiteTarget,
} from "./site-version";
import { usePageSync } from "./page-sync";
import { VersionPair } from "./VersionPair";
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
  const viewport = useRef<HTMLDivElement>(null);
  const diffPosition = useRef(0);
  const [diff, setDiff] = useState(false);
  const [compare, setCompare] = useState<{ version: number; target: string }>();
  const [routeRevision, setRouteRevision] = useState(0);
  const [pairError, setPairError] = useState("");
  const loadingRight = useRef<AbortController | null>(null);
  useEffect(() => () => loadingRight.current?.abort(), []);
  const [primaryRevision, setPrimaryRevision] = useState(0);
  const {
    fromLeft,
    secondary,
    route,
    synchronize,
    toggleSnapshots,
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
        const path = next.pathname + next.search + next.hash;
        if (route.current && route.current !== path)
          setRouteRevision((v) => v + 1);
        route.current = path;
        return;
      }
      const target = next.pathname + next.search + next.hash;
      if (currentTarget.current !== target) setRouteRevision((v) => v + 1);
      currentTarget.current = target;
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

  async function changeRight(version: number, initialLeft?: number) {
    loadingRight.current?.abort();
    const controller = new AbortController();
    loadingRight.current = controller;
    setPairError("");
    setSwitching(true);
    const target = comparisonTarget(currentTarget.current);
    try {
      const view = await openComparison(
        siteId,
        { version, target },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      pinnedVersion.current = version;
      setAccess({ kind: "open", view });
      if (initialLeft) setCompare({ version: initialLeft, target });
      setShowOther(false);
    } catch (error) {
      if (!controller.signal.aborted) setPairError(message(error));
    } finally {
      if (!controller.signal.aborted) setSwitching(false);
    }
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
          {(compact ? !!previous : access.view.versions.length > 1) && (
            <button
              ref={compareButton}
              aria-pressed={compact ? undefined : false}
              aria-label={
                compact ? "Различия с v" + previous : "Сравнить версии"
              }
              disabled={switching}
              onClick={() => {
                const current = access.view.version!;
                const numbers = access.view.versions.map((row) => row.version);
                const other = Math.max(...numbers.filter((n) => n < current));
                setShowOther(false);
                setPairError("");
                diffPosition.current = 0;
                setDiff(compact);
                if (!Number.isFinite(other)) {
                  void changeRight(
                    Math.min(...numbers.filter((n) => n > current)),
                    current,
                  );
                  return;
                }
                setCompare({
                  version: other,
                  target: comparisonTarget(currentTarget.current),
                });
              }}
            >
              {compact ? "Различия с v" + previous : "Сравнить"}
            </button>
          )}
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
        </div>
      )}
      {compare && (
        <header className="compare-controls">
          <button
            autoFocus
            className="compare-toggle"
            aria-pressed={compact ? undefined : true}
            title="Закрыть сравнение"
            aria-label="Закрыть сравнение"
            onClick={() => {
              loadingRight.current?.abort();
              setSwitching(false);
              setPairError("");
              setDiff(false);
              setCompare(undefined);
              requestAnimationFrame(() => compareButton.current?.focus());
            }}
          >
            {compact ? <Icon name="close" /> : "Сравнить"}
          </button>
          <VersionPair
            left={compare.version}
            right={access.view.version!}
            versions={access.view.versions}
            disabled={switching || reading}
            onLeft={(version) => {
              setPairError("");
              setCompare({
                version,
                target: comparisonTarget(currentTarget.current),
              });
              setShowOther(true);
            }}
            onRight={(version) => void changeRight(version)}
          />
          {mobileDiff && <strong>Различия</strong>}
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
              {access.view.projectId && (
                <button
                  className="diff-toggle"
                  aria-pressed={diff}
                  title={
                    diff
                      ? "Вернуться к интерактивным страницам"
                      : "Подсветить изменения на новой версии"
                  }
                  disabled={switching || reading}
                  onClick={() =>
                    toggleSnapshots(
                      diff,
                      viewport.current,
                      diffPosition,
                      setDiff,
                    )
                  }
                >
                  Различия
                </button>
              )}
              <button
                className="repeat-route"
                title={"Перенести страницу и прокрутку · " + direction}
                disabled={reading || switching}
                hidden={diff}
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
              {diff && <div className="diff-slot" ref={setTools} />}
            </>
          )}
        </header>
      )}
      {pairError && (
        <div className="published-site-status" role="alert">
          {pairError}
          <button onClick={() => setPairError("")}>Закрыть</button>
        </div>
      )}
      {compare && access.view.version && access.view.projectId && (
        <VersionDiff
          site={siteId}
          project={access.view.projectId}
          left={compare.version}
          right={access.view.version}
          compact={compact}
          tools={tools}
          position={diffPosition}
          viewport={viewport}
          active={diff}
          discuss={(key, summary) => {
            setShowOther(false);
            setDiff(false);
            iframe.current?.contentWindow?.postMessage(
              {
                type: "notemora:discuss",
                key,
                summary:
                  "v" +
                  compare.version +
                  " → v" +
                  access.view.version +
                  " · " +
                  summary,
              },
              "*",
            );
          }}
          key={[
            compare.version,
            access.view.version,
            routeRevision,
            primaryRevision,
          ].join("-")}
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
