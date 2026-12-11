import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { message, request } from "./api";
import { SITE_VERSION_PARAM, splitSiteTarget } from "./site-version";
import { Notice } from "./ui";

const openSchema = z.object({
  url: z.string().url(),
  name: z.string(),
  version: z.number().int().positive().optional(),
  latestVersion: z.number().int().positive().optional(),
  versions: z
    .array(
      z.object({
        version: z.number().int().positive(),
        publishedAt: z.string(),
      }),
    )
    .default([]),
});
const routeEvent = z.object({
  type: z.literal("notemora:site-route"),
  path: z.string().max(2048),
});

type Access =
  | { kind: "loading" }
  | { kind: "error"; detail: string }
  | { kind: "open"; view: z.infer<typeof openSchema> };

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
        event.source !== iframe.current?.contentWindow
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
            key !== SITE_VERSION_PARAM
          );
        })
        .join("&");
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

  return (
    <main className="published-site-viewer">
      {access.view.version !== undefined && (
        <label className="published-site-version">
          <span className="sr-only">Версия сайта</span>
          <select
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
        </label>
      )}
      {(!ready || switching) && (
        <div className="published-site-status" role="status">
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
        ref={iframe}
        key={access.view.url}
        src={access.view.url}
        title={access.view.name}
        sandbox="allow-scripts allow-forms allow-popups allow-downloads"
        referrerPolicy="no-referrer"
      />
    </main>
  );
}
