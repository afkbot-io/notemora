import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod";
import {
  attachmentSchema,
  date,
  message,
  request,
  siteSchema,
  threadSchema,
} from "./api";
import type { CommentMark, Project, Site, Thread } from "./api";
import { Empty, Notice } from "./ui";

/** Ссылка Storybook восстанавливает только безопасный id истории, без исходных query-параметров. */
function sourceLink(thread: Thread) {
  if (!thread.context.url) return "";
  const url = new URL(thread.context.url);
  if (thread.context.surface === "site" && thread.context.siteId) {
    const page = thread.context.pageKey;
    const extra = page.startsWith(url.pathname)
      ? page.slice(url.pathname.length)
      : "";
    const route =
      /^\?id=[a-z0-9_-]{1,160}$/i.test(extra) &&
      url.pathname.endsWith("/iframe.html")
        ? extra
        : (extra.match(/^#!?\/[^?#]*$/)?.[0] ?? "");
    return `/sites/${thread.context.siteId}${url.pathname}${route}`;
  }
  if (thread.context.surface === "storybook")
    url.searchParams.set("id", thread.context.pageKey);
  return url.href;
}

export function Screenshot({
  projectId,
  id,
}: {
  projectId: string;
  id: string;
}) {
  const [src, setSrc] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    let url = "";
    void fetch(`/api/v1/projects/${projectId}/attachments/${id}`, {
      credentials: "same-origin",
      signal: controller.signal,
      cache: "no-store",
      redirect: "error",
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("Снимок недоступен");
        const blob = await response.blob();
        if (!controller.signal.aborted) {
          url = URL.createObjectURL(blob);
          setSrc(url);
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(message(error));
      });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [projectId, id]);
  return error ? (
    <Notice>{error}</Notice>
  ) : src ? (
    <a href={src} target="_blank" rel="noreferrer" className="screenshot">
      <img src={src} alt="Прикреплённый снимок интерфейса" />
    </a>
  ) : (
    <p className="muted" role="status">
      Загружаем снимок…
    </p>
  );
}

export function Discussions({
  projects,
  openProjects,
  initialSite,
}: {
  projects: Project[];
  openProjects: () => void;
  initialSite?: Site;
}) {
  const [projectId, setProjectId] = useState(initialSite?.projectId ?? "");
  const [surface, setSurface] = useState(initialSite ? "site" : "");
  const [siteId, setSiteId] = useState(initialSite?.id ?? "");
  const [siteRows, setSiteRows] = useState<Site[]>(
    initialSite ? [initialSite] : [],
  );
  const [siteError, setSiteError] = useState("");
  const [search, setSearch] = useState("");
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const pagesLoaded = useRef(1);
  const [threads, setThreads] = useState<Thread[]>([]);
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState<"reply" | "mark" | "remove" | null>(
    null,
  );
  const busy = pending !== null;
  const [confirm, setConfirm] = useState("");
  const [replyTarget, setReplyTarget] = useState("");
  const replyInput = useRef<HTMLTextAreaElement>(null);
  const drafts = useRef(
    new Map<
      string,
      {
        body: string;
        file: File | null;
        requestId: string;
        prepared: {
          requestId: string;
          body: string;
          attachmentIds: string[];
          captureState: "captured" | "none";
        } | null;
      }
    >(),
  );
  const [, renderDraft] = useState(0);
  const actualId = projects.some((p) => p.id === projectId)
    ? projectId
    : (projects[0]?.id ?? "");
  useEffect(() => {
    if (!actualId || surface !== "site") return;
    const controller = new AbortController();
    void request(
      `/v1/projects/${actualId}/sites?include_expired=true`,
      z.array(siteSchema),
      {
        signal: controller.signal,
      },
    )
      .then((sites) => {
        if (!controller.signal.aborted) {
          setSiteRows(sites);
          setSiteError("");
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) setSiteError(message(error));
      });
    return () => controller.abort();
  }, [actualId, surface]);
  const sourceName = (value: Thread) => {
    if (value.context.surface === "storybook") return "Storybook";
    if (value.context.surface === "site")
      return (
        siteRows.find((site) => site.id === value.context.siteId)?.name ??
        value.context.siteName ??
        "Сайт"
      );
    return "Приложение";
  };
  const thread = threads.find((value) => value.id === selected);
  const comments = thread?.comments ?? [];
  const replyTo = comments.find((comment) => comment.id === replyTarget);
  const key = `${actualId}:${selected}:${replyTo?.id ?? ""}`;
  let current = drafts.current.get(key);
  if (!current) {
    current = {
      body: "",
      file: null,
      requestId: crypto.randomUUID(),
      prepared: null,
    };
    drafts.current.set(key, current);
  }
  const intent = current;
  const draft = intent.body,
    file = intent.file;
  function setDraft(value: string) {
    intent.body = value;
    intent.requestId = crypto.randomUUID();
    intent.prepared = null;
    renderDraft((value) => value + 1);
  }
  function setFile(value: File | null) {
    intent.file = value;
    intent.requestId = crypto.randomUUID();
    intent.prepared = null;
    renderDraft((value) => value + 1);
  }
  const latestRequest = useRef(0);
  const load = useCallback(
    async (signal?: AbortSignal, appendCursor?: string) => {
      if (!actualId) return;
      const sequence = ++latestRequest.current;
      setLoading(true);
      try {
        let cursor: string | null = appendCursor ?? null;
        const loaded: Thread[] = [];
        let count = 0;
        const wanted = appendCursor ? 1 : pagesLoaded.current;
        do {
          const query = new URLSearchParams({ search });
          if (surface) query.set("surface", surface);
          if (surface === "site" && siteId) query.set("siteId", siteId);
          if (cursor) query.set("cursor", cursor);
          const data = await request(
            `/v1/projects/${actualId}/threads?${query}`,
            z.object({
              threads: z.array(threadSchema),
              nextCursor: z.string().nullable(),
            }),
            { signal },
          );
          loaded.push(...data.threads);
          cursor = data.nextCursor;
          count++;
        } while (cursor && count < wanted);
        if (sequence === latestRequest.current && !signal?.aborted) {
          setThreads((previous) =>
            appendCursor ? [...previous, ...loaded] : loaded,
          );
          setNextCursor(cursor);
          pagesLoaded.current = appendCursor ? pagesLoaded.current + 1 : count;
          if (!appendCursor)
            setSelected((value) =>
              loaded.some((thread) => thread.id === value)
                ? value
                : (loaded[0]?.id ?? ""),
            );
          setError("");
        }
      } catch (error) {
        if (!signal?.aborted && sequence === latestRequest.current)
          setError(message(error));
      } finally {
        if (!signal?.aborted && sequence === latestRequest.current)
          setLoading(false);
      }
    },
    [actualId, search, surface, siteId],
  );
  useEffect(() => {
    const controller = new AbortController();
    pagesLoaded.current = 1;
    setThreads([]);
    setNextCursor(null);
    setLoading(true);
    const timer = window.setTimeout(() => void load(controller.signal), 200);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [load]);
  useEffect(() => {
    const refresh = () => {
      if (!document.hidden && !busy && !loading) void load();
    };
    const interval = setInterval(refresh, 30000);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", refresh);
    };
  }, [load, busy, loading]);
  const commentIds = new Set(comments.map((comment) => comment.id));
  const replies = new Map<string, typeof comments>();
  for (const comment of comments) {
    if (comment.parentCommentId && commentIds.has(comment.parentCommentId)) {
      const group = replies.get(comment.parentCommentId) ?? [];
      group.push(comment);
      replies.set(comment.parentCommentId, group);
    }
  }
  const orderedComments = comments.flatMap((comment) =>
    comment.parentCommentId && commentIds.has(comment.parentCommentId)
      ? []
      : [comment, ...(replies.get(comment.id) ?? [])],
  );
  async function reply(event: FormEvent) {
    event.preventDefault();
    if (busy || !thread || !draft.trim()) return;
    setPending("reply");
    setError("");
    ++latestRequest.current;
    try {
      const attachmentIds: string[] = [];
      if (!intent.prepared && file) {
        const form = new FormData();
        form.set("file", file);
        const upload = await request(
          `/v1/projects/${actualId}/attachments`,
          attachmentSchema,
          { method: "POST", body: form },
        );
        attachmentIds.push(upload.id);
      }
      if (!intent.prepared)
        intent.prepared = {
          requestId: intent.requestId,
          body: draft,
          attachmentIds,
          captureState: attachmentIds.length ? "captured" : "none",
        };
      await request(
        `/v1/projects/${actualId}/threads/${thread.id}/comments`,
        threadSchema,
        {
          method: "POST",
          body: { ...intent.prepared, parentCommentId: replyTo?.id },
        },
      );
      setDraft("");
      setFile(null);
      intent.requestId = crypto.randomUUID();
      intent.prepared = null;
      setReplyTarget("");
      await load();
    } catch (error) {
      setError(message(error));
    } finally {
      setPending(null);
    }
  }
  async function setMark(id: string, mark: CommentMark, checked: boolean) {
    if (busy) return;
    setPending("mark");
    setError("");
    setLoading(false);
    ++latestRequest.current;
    try {
      const updated = await request(
        `/v1/projects/${actualId}/comments/${id}/status`,
        threadSchema,
        { method: "PUT", body: { mark, checked } },
      );
      setThreads((values) =>
        values.map((value) => (value.id === updated.id ? updated : value)),
      );
    } catch (error) {
      setError(message(error));
    } finally {
      setPending(null);
    }
  }
  async function remove(id: string) {
    setPending("remove");
    ++latestRequest.current;
    try {
      await request(`/v1/projects/${actualId}/comments/${id}`, z.undefined(), {
        method: "DELETE",
      });
      setConfirm("");
      if (replyTarget === id) setReplyTarget("");
      await load();
    } catch (error) {
      setError(message(error));
    } finally {
      setPending(null);
    }
  }
  if (!projects.length)
    return (
      <Empty title="Нет проектов">
        <button className="primary" onClick={openProjects}>
          Открыть проекты
        </button>
      </Empty>
    );
  return (
    <>
      <div className="filters">
        <label className="sr-only" htmlFor="project-filter">
          Проект
        </label>
        <select
          id="project-filter"
          value={actualId}
          onChange={(event) => {
            setProjectId(event.target.value);
            setSiteId("");
            setSiteRows([]);
            setSelected("");
            setReplyTarget("");
          }}
          disabled={busy}
        >
          {projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}
            </option>
          ))}
        </select>
        <label className="sr-only" htmlFor="surface-filter">
          Источник
        </label>
        <select
          id="surface-filter"
          disabled={busy}
          value={surface}
          onChange={(event) => setSurface(event.target.value)}
        >
          <option value="">Все источники</option>
          <option value="app">Приложение</option>
          <option value="storybook">Storybook</option>
          <option value="site">Опубликованные сайты</option>
        </select>
        {surface === "site" && (
          <select
            aria-label="Сайт"
            value={siteId}
            disabled={busy}
            onChange={(event) => setSiteId(event.target.value)}
          >
            <option value="">Все сайты</option>
            {siteRows.map((site) => (
              <option key={site.id} value={site.id}>
                {site.name}
                {site.url ? "" : " (ссылка закрыта)"}
              </option>
            ))}
          </select>
        )}
        <input
          aria-label="Поиск обсуждений"
          disabled={busy}
          type="search"
          maxLength={200}
          placeholder="Текст, автор или страница"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <button disabled={loading || busy} onClick={() => void load()}>
          {loading ? "Загрузка…" : "Обновить"}
        </button>
      </div>
      {error && <Notice>{error}</Notice>}
      {surface === "site" && siteError && <Notice>{siteError}</Notice>}
      <div
        className={
          threads.length ? "review-layout" : "review-layout empty-review"
        }
      >
        <section className="thread-list" aria-label="Обсуждения">
          {threads.length ? (
            threads.map((value) => (
              <button
                key={value.id}
                className={
                  value.id === selected ? "thread-row selected" : "thread-row"
                }
                disabled={busy}
                onClick={() => {
                  setSelected(value.id);
                  setReplyTarget("");
                }}
              >
                <div className="thread-row-top">
                  <span className="badge">{sourceName(value)}</span>
                  <span>{value.comments.length}</span>
                </div>
                <strong>{value.context.pageTitle}</strong>
                <p>{value.comments[0]?.body}</p>
                <span className="muted small">{value.anchor.label}</span>
              </button>
            ))
          ) : (
            <Empty
              title={
                loading
                  ? "Загрузка…"
                  : search
                    ? "Ничего не найдено"
                    : "Нет обсуждений"
              }
            ></Empty>
          )}
          {nextCursor && (
            <button
              className="load-more"
              disabled={loading || busy}
              onClick={() => void load(undefined, nextCursor)}
            >
              Загрузить ещё
            </button>
          )}
        </section>
        <section className="thread-detail" aria-label="Переписка">
          {thread ? (
            <>
              <header className="detail-header">
                <span className="badge">{sourceName(thread)}</span>
                <h2>{thread.context.pageTitle}</h2>
                <p>{thread.anchor.label}</p>
                <code>{thread.anchor.selector}</code>
                <div className="detail-meta">
                  <span>Сборка: {thread.context.build || "Не указана"}</span>
                  {thread.context.url && (
                    <a
                      href={sourceLink(thread)}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Открыть страницу
                    </a>
                  )}
                </div>
              </header>
              <div className="messages">
                {orderedComments.map((comment) => (
                  <article
                    className={
                      comment.parentCommentId
                        ? "comment comment-reply"
                        : "comment"
                    }
                    key={comment.id}
                  >
                    <header>
                      <strong>{comment.author.name}</strong>
                      <time dateTime={comment.createdAt}>
                        {date(comment.createdAt)}
                      </time>
                    </header>
                    <p>{comment.body}</p>
                    {comment.attachments.map((item) => (
                      <Screenshot
                        key={item.id}
                        projectId={actualId}
                        id={item.id}
                      />
                    ))}
                    {!comment.attachments.length && (
                      <span className="muted small">
                        {comment.captureState === "failed"
                          ? "Автоматический снимок не получен"
                          : "Без нового снимка"}
                      </span>
                    )}
                    <div className="comment-actions">
                      {(
                        [
                          ["fixed", "Исправлено"],
                          ["confirmed", "Подтверждено"],
                        ] as const
                      ).map(([mark, label]) => {
                        const fixed =
                          comment.status === "fixed" ||
                          comment.status === "confirmed";
                        const pressed =
                          mark === "fixed"
                            ? fixed
                            : comment.status === "confirmed";
                        if (comment.canSetStatus === false) {
                          return comment.status === mark ? (
                            <span className="badge" key={mark}>
                              {label}
                            </span>
                          ) : null;
                        }
                        return (
                          <button
                            key={mark}
                            className="comment-mark"
                            aria-pressed={pressed}
                            aria-disabled={pending === "mark" || undefined}
                            disabled={
                              (busy && pending !== "mark") ||
                              (mark === "confirmed" && !fixed)
                            }
                            onClick={() =>
                              void setMark(comment.id, mark, !pressed)
                            }
                          >
                            <span className="mark-icon" aria-hidden="true">
                              {pressed ? "✓" : "☐"}
                            </span>
                            {label}
                          </button>
                        );
                      })}
                      {!comment.parentCommentId && (
                        <button
                          className="text-button"
                          disabled={busy}
                          onClick={() => {
                            setReplyTarget(comment.id);
                            replyInput.current?.focus();
                          }}
                        >
                          Ответить
                        </button>
                      )}
                    </div>
                    <footer>
                      <span className="muted small">
                        До {date(comment.expiresAt)}
                      </span>
                      {comment.canDelete &&
                        (confirm === comment.id ? (
                          <div className="inline-actions">
                            <button
                              className="danger"
                              disabled={busy}
                              onClick={() => void remove(comment.id)}
                            >
                              Удалить сообщение
                            </button>
                            <button onClick={() => setConfirm("")}>
                              Отмена
                            </button>
                          </div>
                        ) : (
                          <button
                            className="text-button"
                            disabled={busy}
                            onClick={() => setConfirm(comment.id)}
                          >
                            Удалить
                          </button>
                        ))}
                    </footer>
                  </article>
                ))}
              </div>
              <form
                className="reply-form"
                onSubmit={(event) => void reply(event)}
              >
                <div className="inline-actions">
                  <label htmlFor="reply-body">
                    {replyTo
                      ? `Ответ на комментарий · ${replyTo.author.name}`
                      : "Ответить в обсуждении"}
                  </label>
                  {replyTo && (
                    <button
                      type="button"
                      className="text-button"
                      disabled={busy}
                      onClick={() => {
                        setReplyTarget("");
                        replyInput.current?.focus();
                      }}
                    >
                      Отменить ответ
                    </button>
                  )}
                </div>
                {replyTo && <p className="reply-quote">{replyTo.body}</p>}
                <textarea
                  ref={replyInput}
                  id="reply-body"
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  maxLength={4000}
                  rows={3}
                  placeholder="Ответ"
                  required
                  disabled={busy}
                />
                <label className="file-label">
                  Добавить снимок
                  <input
                    key={key}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    disabled={busy}
                    onChange={(event) =>
                      setFile(event.target.files?.[0] ?? null)
                    }
                  />
                </label>
                {file && <span className="small muted">{file.name}</span>}
                <button className="primary" disabled={busy || !draft.trim()}>
                  {pending === "reply" ? "Отправка…" : "Отправить ответ"}
                </button>
              </form>
            </>
          ) : threads.length ? (
            <Empty title="Выберите обсуждение" />
          ) : null}
        </section>
      </div>
    </>
  );
}
