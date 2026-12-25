import { createPortal } from "react-dom";
import { useLayoutEffect, useEffect, useRef, useState } from "react";
import { z } from "zod/mini";
import { message } from "./api";
import { highlight, snapshots } from "./page-comparison";
import { useCollection } from "./useCollection";
import { Icon } from "./Icon";
import { Notice } from "./ui";

const diffSchema = z.object({
  added: z.array(z.string()),
  removed: z.array(z.string()),
  changed: z.array(z.string()),
  unchanged: z.number(),
});
const names = {
  added: "Добавлены",
  removed: "Удалены",
  changed: "Изменены",
} as const;

type Versions = {
  site: string;
  project: string;
  left: number;
  right: number;
  compact: boolean;
  active: boolean;
  viewport: React.RefObject<HTMLDivElement | null>;
  tools: HTMLDivElement | null;
  position: React.RefObject<number>;
};

function useFiles({ site, project, left, right }: Versions) {
  const before = Math.min(left, right),
    after = Math.max(left, right);
  const files = useCollection(
    "/v1/projects/" +
      project +
      "/sites/" +
      site +
      "/diff?before=" +
      before +
      "&after=" +
      after,
    diffSchema,
  );
  return files;
}
function Files({ files }: { files: ReturnType<typeof useFiles> }) {
  if (files.error) return <Notice>{files.error}</Notice>;
  if (!files.data)
    return (
      <span className="busy" role="status">
        Файлы…
      </span>
    );
  const data = files.data;
  return (
    <aside className="diff-files" aria-label="Файлы сборки">
      {(["changed", "added", "removed"] as const).map(
        (key) =>
          data[key].length > 0 && (
            <div key={key}>
              <strong>
                {names[key]} · {data[key].length}
              </strong>
              {data[key].map((path) => (
                <code key={path}>{path}</code>
              ))}
            </div>
          ),
      )}
      <p>Без изменений · {data.unchanged}</p>
    </aside>
  );
}

function paint(
  canvas: HTMLCanvasElement | null,
  image: ImageData,
  height: number,
) {
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx) throw new Error("Снимок недоступен.");
  canvas.width = image.width;
  canvas.height = height;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, image.height, image.width, height - image.height);
  ctx.putImageData(image, 0, 0);
  return ctx;
}

/** Храним только готовые холсты текущей пары до закрытия сравнения. */
export function VersionDiff(props: Versions) {
  const [cached, setCached] = useState(false);
  if (!props.active && !cached) return null;
  return <CapturedPair {...props} cache={setCached} />;
}

function CapturedPair(props: Versions & { cache: (ready: boolean) => void }) {
  const { active, cache } = props;
  const files = useFiles(props);
  const [showFiles, setShowFiles] = useState(false);
  const newer = Math.max(props.left, props.right);
  const older = Math.min(props.left, props.right);
  const [showOld, setShowOld] = useState(false);
  const original = useRef<HTMLCanvasElement>(null),
    marked = useRef<HTMLCanvasElement>(null);
  const scroll = props.viewport;
  const [scrollable, setScrollable] = useState(false);
  useEffect(() => {
    const viewport = scroll.current;
    const image = original.current?.parentElement;
    if (!viewport || !image) return;
    const observer = new ResizeObserver(() =>
      setScrollable(viewport.scrollHeight > viewport.clientHeight + 1),
    );
    observer.observe(viewport);
    observer.observe(image);
    return () => observer.disconnect();
  }, []);
  const [revision, setRevision] = useState(0);

  const [error, setError] = useState("");
  const [rows, setRows] = useState<number[]>();
  const [index, setIndex] = useState(-1);
  useLayoutEffect(() => {
    const viewport = scroll.current;
    if (!active || !rows || !viewport) return;
    viewport.scrollTop = props.position.current;
    // Событие scroll может прийти уже после смены версии в WebKit.
    return () => {
      props.position.current = viewport.scrollTop;
    };
  }, [active, rows, props.position, scroll]);
  useEffect(() => {
    const controller = new AbortController();
    snapshots(controller.signal)
      .then(([a, b]) => {
        if (controller.signal.aborted) return;
        const [before, after] = props.left < props.right ? [a, b] : [b, a];
        const { result, regions } = highlight(before, after);
        paint(original.current, before, result.height);
        const ctx = paint(marked.current, result, result.height);
        ctx.strokeStyle = "#e32654";
        ctx.lineWidth = 2;
        ctx.fillStyle = "rgba(226,38,84,.05)";
        for (const area of regions) {
          const x = Math.max(1, area.left - 24),
            y = Math.max(1, area.top - 6);
          ctx.beginPath();
          ctx.roundRect(
            x,
            y,
            Math.min(result.width - 1, area.right + 25) - x,
            Math.min(result.height - 1, area.bottom + 7) - y,
            5,
          );
          ctx.fill();
          ctx.stroke();
        }
        setRows(regions.map((area) => area.top));
        cache(true);
      })
      .catch((reason) => {
        if (!controller.signal.aborted) {
          setRows(undefined);
          setError(message(reason));
        }
      })
      .finally(() => controller.abort());
    return () => controller.abort();
  }, [revision, props.left, props.right, cache]);
  useEffect(() => {
    let timer: number | undefined;
    function resize() {
      window.clearTimeout(timer);
      cache(false);
      if (!active) return;
      timer = window.setTimeout(() => {
        setIndex(-1);
        setError("");
        setRevision((v) => v + 1);
      }, 250);
    }
    window.addEventListener("resize", resize);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("resize", resize);
    };
  }, [active, cache]);
  function jump(direction: number) {
    const el = scroll.current;
    if (!el || !rows?.length || !marked.current) return;
    const next =
      index < 0
        ? direction > 0
          ? 0
          : rows.length - 1
        : (index + direction + rows.length) % rows.length;
    setIndex(next);
    setShowOld(false);
    el.scrollTop =
      (rows[next]! * (marked.current.clientWidth || el.clientWidth)) /
        marked.current.width -
      el.clientHeight * 0.25;
  }
  const toolbar = (
    <div className="diff-tools">
      {!rows && !error && !props.compact && (
        <span className="busy" role="status">
          Сравниваем…
        </span>
      )}
      {rows && (
        <div className="diff-jump" role="status">
          {rows.length && !scrollable ? (
            <>
              <span className="diff-key" />
              {rows.length === 1 ? "1 изменение" : "Участков · " + rows.length}
            </>
          ) : rows.length === 1 ? (
            <button
              className="single-change"
              aria-label="Следующее изменение"
              onClick={() => jump(1)}
            >
              <span className="diff-key" />К изменению <Icon name="down" />
            </button>
          ) : rows.length ? (
            <>
              <span className="diff-key" />
              {index < 0
                ? "Участков · " + rows.length
                : index + 1 + " / " + rows.length}
              <button
                aria-label="Предыдущее изменение"
                onClick={() => jump(-1)}
              >
                <Icon name="up" />
              </button>
              <button aria-label="Следующее изменение" onClick={() => jump(1)}>
                <Icon name="down" />
              </button>
            </>
          ) : (
            "Снимки совпадают"
          )}
        </div>
      )}
      <button
        aria-label="Обновить снимки"
        title="Обновить снимки"
        disabled={!rows && !error}
        onClick={() => {
          cache(false);
          setIndex(-1);
          setRows(undefined);
          setError("");
          setRevision((v) => v + 1);
        }}
      >
        <Icon name="refresh" />
      </button>
      <button
        className="files-toggle"
        aria-expanded={showFiles}
        onClick={() => setShowFiles((v) => !v)}
      >
        Файлы
        {files.data &&
          " · " +
            (files.data.changed.length +
              files.data.removed.length +
              files.data.added.length)}
      </button>
    </div>
  );
  const versions = [props.left, props.right];
  return (
    <section
      className="diff-view"
      hidden={!active}
      aria-busy={!rows && !error}
      aria-label="Различия версий"
    >
      {active &&
        (props.compact
          ? toolbar
          : props.tools && createPortal(toolbar, props.tools))}
      <div className="diff-body">
        {showFiles && <Files files={files} />}
        <div className="diff-pages">
          {props.compact && (
            <div className="diff-labels">
              {versions.map((version) => {
                const latest = version === newer;
                const label = (
                  <>
                    v{version} {latest ? "· Новая" : "· Прежняя"}
                  </>
                );
                return (
                  <button
                    key={version}
                    aria-pressed={latest !== showOld}
                    onClick={() => setShowOld(!latest)}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          )}
          <div
            className="diff-scroll"
            ref={scroll}
            tabIndex={0}
            aria-label="Снимки страниц"
          >
            {!rows &&
              (error ? (
                <Notice>{error}</Notice>
              ) : (
                <p className="busy" role="status">
                  Сравниваем страницы…
                </p>
              ))}
            <div className="diff-stack" hidden={!rows}>
              {versions.map((version) =>
                version === older ? (
                  <canvas
                    key={version}
                    ref={original}
                    data-version={version}
                    aria-label={"Снимок v" + version}
                    hidden={props.compact && !showOld}
                  />
                ) : (
                  <canvas
                    key={version}
                    ref={marked}
                    data-version={version}
                    aria-label="Подсветка изменений"
                    hidden={props.compact && showOld}
                  />
                ),
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
