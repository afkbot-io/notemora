import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { message, request } from "./api";
import { Notice } from "./ui";

const openSchema = z.object({ url: z.string().url(), name: z.string() });
const routeEvent = z.object({
  type: z.literal("notemora:site-route"),
  path: z.string().max(2048),
});

export function SiteViewer({
  siteId,
  target,
}: {
  siteId: string;
  target: string;
}) {
  const [view, setView] = useState<z.infer<typeof openSchema>>();
  const [ready, setReady] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [delayed, setDelayed] = useState(false);
  const iframe = useRef<HTMLIFrameElement>(null);

  async function open() {
    setLoading(true);
    setError("");
    setReady(false);
    setDelayed(false);
    try {
      const response = await request("/site-access/sandbox", openSchema, {
        method: "POST",
        body: { siteId, target },
      });
      if (new URL(response.url).origin !== location.origin)
        throw new Error("Проверьте адрес кабинета Notemora.");
      setView(response);
    } catch (error) {
      setError(message(error));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!view) return;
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
      next.searchParams.delete("__notemora_view");
      setReady(true);
      setDelayed(false);
      window.clearTimeout(timer);
      const path = `/sites/${siteId}${next.pathname}${next.search}${next.hash}`;
      if (location.pathname + location.search + location.hash !== path)
        history.replaceState(null, "", path);
    }
    window.addEventListener("message", receive);
    const timer = window.setTimeout(() => setDelayed(true), 8000);
    return () => {
      window.removeEventListener("message", receive);
      window.clearTimeout(timer);
    };
  }, [view, siteId]);

  if (view) {
    return (
      <main className="published-site-viewer">
        {!ready && (
          <div className="published-site-status" role="status">
            {delayed ? (
              <>
                <span>Сайт не загрузился. Проверьте сообщение ниже.</span>{" "}
                <button
                  onClick={() => {
                    setView(undefined);
                    setDelayed(false);
                  }}
                >
                  Повторить вход
                </button>
              </>
            ) : (
              "Загружаем сайт…"
            )}
          </div>
        )}
        <iframe
          ref={iframe}
          src={view.url}
          title={view.name}
          sandbox="allow-scripts allow-forms allow-popups allow-downloads"
          referrerPolicy="no-referrer"
        />
      </main>
    );
  }

  return (
    <main className="authorize-box">
      <div className="brand">
        <span className="brand-mark">n</span>Notemora
      </div>
      <h1>Приватный сайт проекта</h1>
      <p className="muted">На сайте включатся комментарии от вашего имени.</p>
      {error && <Notice>{error}</Notice>}
      <button
        className="primary full"
        disabled={loading}
        onClick={() => void open()}
      >
        {loading ? "Проверяем доступ…" : "Открыть сайт"}
      </button>
      <a href="/">В кабинет Notemora</a>
    </main>
  );
}
