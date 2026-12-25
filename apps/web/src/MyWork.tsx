import { useEffect, useState } from "react";
import { z } from "zod/mini";
import { date, message, request } from "./api";
import { Empty, Notice } from "./ui";

const schema = z.object({
  nextOffset: z.nullable(z.number()),
  items: z.array(
    z.object({
      threadId: z.string(),
      reviewId: z.nullable(z.string()),
      title: z.string(),
      projectId: z.string(),
      projectName: z.string(),
      siteName: z.nullable(z.string()),
      siteVersion: z.nullable(z.number()),
      assigned: z.boolean(),
      owned: z.boolean(),
      preview: z.string(),
      participated: z.boolean(),
      mentioned: z.boolean(),
      unread: z.number(),
      latest: z.string(),
    }),
  ),
});
const categories = [
  ["all", "Всё"],
  ["unread", "Непрочитанные"],
  ["assigned", "Назначено мне"],
  ["mentioned", "Упоминания"],
  ["owned", "На моих сайтах"],
  ["participated", "Я участвую"],
];

export default function MyWork({ projectId }: { projectId: string }) {
  const [category, setCategory] = useState(
    location.pathname === "/notifications" ? "unread" : "all",
  );
  const [search, setSearch] = useState("");
  const [all, setAll] = useState(true);
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [data, setData] = useState<z.infer<typeof schema>>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ category, offset: String(offset) });
    if (!all && projectId) query.set("projectId", projectId);
    if (search.trim()) query.set("search", search.trim());
    setError("");
    setData(undefined);
    const timer = setTimeout(
      () => {
        void request("/notifications/work?" + query, schema, {
          signal: controller.signal,
        })
          .then((result) => {
            if (!controller.signal.aborted) setData(result);
          })
          .catch((reason) => {
            if (!controller.signal.aborted) setError(message(reason));
          });
      },
      search ? 200 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [search, category, all, offset, projectId, revision]);
  useEffect(() => {
    function refresh() {
      if (!document.hidden) setRevision((value) => value + 1);
    }
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);
  async function mark(thread: string) {
    try {
      await request("/notifications/work/" + thread + "/read", z.undefined(), {
        method: "POST",
      });
      if (category === "unread") {
        setOffset(0);
        setRevision((value) => value + 1);
      } else
        setData(
          (old) =>
            old && {
              ...old,
              items: old.items.map((item) =>
                item.threadId === thread ? { ...item, unread: 0 } : item,
              ),
            },
        );
    } catch (reason) {
      setError(message(reason));
    }
  }
  return (
    <>
      <div className="filters work-filters">
        <input
          aria-label="Поиск в моей работе"
          type="search"
          placeholder="Проект, сайт или текст"
          maxLength={200}
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setOffset(0);
          }}
        />
        <select
          aria-label="Область работы"
          value={all ? "all" : "project"}
          onChange={(event) => {
            setAll(event.target.value === "all");
            setOffset(0);
          }}
        >
          <option value="all">Все проекты</option>
          {projectId && <option value="project">Выбранный проект</option>}
        </select>
        <select
          aria-label="Вид работы"
          value={category}
          onChange={(event) => {
            setCategory(event.target.value);
            setOffset(0);
          }}
        >
          {categories.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
        <button onClick={() => setRevision((value) => value + 1)}>
          Обновить
        </button>
      </div>
      {error && <Notice>{error}</Notice>}
      {!data && !error && <p role="status">Загрузка…</p>}
      {data?.items.length === 0 && (
        <Empty
          title={
            search.trim()
              ? "Ничего не найдено"
              : category === "unread"
                ? "Все уведомления прочитаны"
                : "Нет обсуждений по этому фильтру"
          }
        />
      )}
      {data?.items.map((item) => {
        const query = new URLSearchParams({
          project: item.projectId,
          thread: item.threadId,
        });
        if (item.reviewId) query.set("review", item.reviewId);
        return (
          <article className="work-row" key={item.threadId}>
            <div>
              <small>
                {[
                  item.projectName,
                  item.siteName,
                  item.siteVersion && "Версия " + item.siteVersion,
                  date(item.latest),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </small>
              <a href={"/?" + query}>{item.title}</a>
              <div>{item.preview}</div>
              <span>
                {[
                  item.owned && "Мой сайт",
                  item.assigned && "Назначено мне",
                  item.mentioned && "Упоминание",
                  item.participated && "Я участвую",
                ]
                  .filter(Boolean)
                  .join(" · ") || "Уведомление"}
              </span>
            </div>
            {item.unread > 0 && (
              <div className="inline-actions">
                <strong>Новых: {item.unread}</strong>
                <button onClick={() => void mark(item.threadId)}>
                  Прочитано
                </button>
              </div>
            )}
          </article>
        );
      })}
      <div className="inline-actions">
        {offset > 0 && (
          <button onClick={() => setOffset(offset - 50)}>Назад</button>
        )}
        {data?.nextOffset != null && (
          <button onClick={() => setOffset(data.nextOffset ?? 0)}>Далее</button>
        )}
      </div>
    </>
  );
}
