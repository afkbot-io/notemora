import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { message, request } from "./api";
import { Notice } from "./ui";

const openSchema = z.object({ url: z.string().url(), name: z.string() });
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
  const currentTarget = useRef(target);

  useEffect(() => {
    const controller = new AbortController();
    void request("/site-access/sandbox", openSchema, {
      method: "POST",
      body: { siteId, target: currentTarget.current },
      signal: controller.signal,
    })
      .then((view) => {
        if (controller.signal.aborted) return;
        if (new URL(view.url).origin !== location.origin)
          throw new Error("Сайт находится на другом домене.");
        setAccess({ kind: "open", view });
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setAccess({ kind: "error", detail: message(error) });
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
          return key !== "__notemora_view" && key !== "__notemora_thread";
        })
        .join("&");
      currentTarget.current = next.pathname + next.search + next.hash;
      setReady(true);
      const path = `/sites/${siteId}${currentTarget.current}`;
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
      {!ready && (
        <div className="published-site-status" role="status">
          {delayed ? (
            <>
              <span>Сайт не загрузился.</span>{" "}
              <button onClick={retry}>Повторить</button>
            </>
          ) : (
            "Загружаем сайт…"
          )}
        </div>
      )}
      <iframe
        ref={iframe}
        src={access.view.url}
        title={access.view.name}
        sandbox="allow-scripts allow-forms allow-popups allow-downloads"
        referrerPolicy="no-referrer"
      />
    </main>
  );
}
