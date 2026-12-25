import {
  OffsetNavigation,
  useOffsetHistory,
  nextOffsetSchema,
} from "./OffsetNavigation";
import { Icon } from "./Icon";
import { previousLink } from "./site-version";
import { useCollection } from "./useCollection";
import { useState } from "react";
import { z } from "zod/mini";
import { date, message, request } from "./api";
import { Empty, Notice } from "./ui";

const schema = z.object({
  nextOffset: nextOffsetSchema,
  items: z.array(
    z.object({
      threadId: z.string(),
      reviewId: z.nullable(z.string()),
      title: z.string(),
      projectId: z.string(),
      projectName: z.string(),
      siteName: z.nullable(z.string()),
      comparisonSiteId: z.nullish(z.uuid()),
      sitePath: z.nullish(z.string()),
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
  const pages = useOffsetHistory();
  const { offset } = pages;
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const query = new URLSearchParams({ category, offset: String(offset) });
  if (!all && projectId) query.set("projectId", projectId);
  if (search.trim()) query.set("search", search.trim());
  const path = "/notifications/work?" + query;
  const work = useCollection(path, schema, {
    onFocus: true,
    delay: search.trim() ? 200 : 0,
  });
  const data = work.data;
  const [failure, setFailure] = useState<{ path: string; detail: string }>();
  const error = work.error ?? (failure?.path === path ? failure.detail : "");
  async function mark(thread: string) {
    if (pending.has(thread)) return;
    setFailure(undefined);
    setPending((previous) => new Set(previous).add(thread));
    try {
      await request("/notifications/work/" + thread + "/read", z.undefined(), {
        method: "POST",
      });
      if (!work.isCurrent()) {
        work.reload();
        return;
      }
      if (category === "unread") {
        pages.reset();
        work.reload();
      } else
        work.update(
          (old) =>
            old && {
              ...old,
              items: old.items.map((item) =>
                item.threadId === thread ? { ...item, unread: 0 } : item,
              ),
            },
        );
    } catch (reason) {
      if (work.isCurrent()) setFailure({ path, detail: message(reason) });
    } finally {
      setPending((previous) => {
        const next = new Set(previous);
        next.delete(thread);
        return next;
      });
    }
  }
  const nextOffset = data?.nextOffset ?? null;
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
            pages.reset();
          }}
        />
        <select
          aria-label="Область работы"
          value={all ? "all" : "project"}
          onChange={(event) => {
            setAll(event.target.value === "all");
            pages.reset();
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
            pages.reset();
          }}
        >
          {categories.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
        <button
          aria-label="Обновить"
          title="Обновить"
          onClick={() => {
            setFailure(undefined);
            work.reload();
          }}
        >
          <Icon name="refresh" />
          <span>Обновить</span>
        </button>
      </div>
      {error && <Notice>{error}</Notice>}
      {!data && !error && (
        <p className="busy" role="status">
          Загрузка…
        </p>
      )}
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
        const diff =
          item.comparisonSiteId && item.siteVersion && item.siteVersion > 1
            ? previousLink(
                item.comparisonSiteId,
                item.sitePath ?? "/",
                item.siteVersion,
              )
            : "";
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
              {diff && item.siteVersion && (
                <a className="work-diff" href={diff}>
                  Различия с v{item.siteVersion - 1}
                </a>
              )}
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
                <button
                  disabled={pending.has(item.threadId)}
                  onClick={() => void mark(item.threadId)}
                >
                  Прочитано
                </button>
              </div>
            )}
          </article>
        );
      })}
      <div className="inline-actions">
        <OffsetNavigation pages={pages} next={nextOffset} />
      </div>
    </>
  );
}
