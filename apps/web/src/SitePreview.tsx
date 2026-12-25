import { useEffect, useRef, useState } from "react";
import { z } from "zod/mini";
import { request } from "./api";
import type { Site } from "./api";

const sessionSchema = z.object({ url: z.url(), coverUrl: z.optional(z.url()) });

/** Только видимые карточки получают сессию. Старые серверы могут вернуть обложку в ответе. */
function LivePreview({ site }: { site: Site }) {
  const [url, setUrl] = useState("");
  const [cover, setCover] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void request("/site-access/sandbox", sessionSchema, {
      method: "POST",
      body: {
        siteId: site.id,
        version: site.version,
        target: "/",
        preview: true,
      },
      signal: controller.signal,
    })
      .then((result) => {
        if (controller.signal.aborted) return;
        const target = new URL(result.url);
        if (
          target.origin !== location.origin ||
          !target.searchParams.has("__notemora_view")
        )
          throw new Error();
        if (result.coverUrl && site.coverPath === undefined) {
          const image = new URL(result.coverUrl);
          if (
            image.origin === location.origin &&
            image.pathname.startsWith("/__notemora/content/")
          )
            setCover(image.href);
        }
        setUrl(target.href);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [site.id, site.version, site.coverPath]);
  if (cover)
    return (
      <img
        src={cover}
        alt=""
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setCover("")}
      />
    );
  if (!url)
    return (
      <span className={failed ? undefined : "busy"}>
        {failed ? "Превью недоступно" : "Загрузка…"}
      </span>
    );
  return (
    <iframe
      src={url}
      tabIndex={-1}
      title={"Превью " + site.name}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
    />
  );
}

/** Статичная обложка не запускает код прототипа и не создаёт сессию просмотра. */
export function SitePreview({
  site,
  active,
  onPreview,
}: {
  site: Site;
  active: boolean;
  onPreview: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => setVisible(entries.some((entry) => entry.isIntersecting)),
      { rootMargin: "80px" },
    );
    if (ref.current) observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  const thumbnail = site.coverPath && !broken;
  const manual = !thumbnail && !active && site.coverPath !== undefined;
  return (
    <div ref={ref} className="thumb">
      {manual ? (
        <button
          className="secondary"
          aria-label={"Показать превью " + site.name}
          onClick={onPreview}
        >
          Показать превью
        </button>
      ) : (
        visible &&
        (thumbnail ? (
          <img
            alt=""
            decoding="async"
            referrerPolicy="no-referrer"
            src={`/api/v1/projects/${site.projectId}/sites/${site.id}/thumbnail?version=${site.version}`}
            onError={() => setBroken(true)}
          />
        ) : (
          <LivePreview site={site} />
        ))
      )}
      <small aria-hidden="true">v{site.version}</small>
      {site.url && !manual && (
        <a
          href={site.url}
          title={"Открыть " + site.name}
          target="_blank"
          rel="noreferrer"
          tabIndex={-1}
          aria-hidden="true"
        />
      )}
    </div>
  );
}
