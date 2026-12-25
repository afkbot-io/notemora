import {
  loadThreadPages,
  includeLinkedThread,
  mergeThreads,
} from "./thread-pages";
import { DiscussionFilters } from "./DiscussionFilters";
import { useDiscussionFilters } from "./useDiscussionFilters";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod/mini";
import {
  attachmentSchema,
  canManageProject,
  date,
  message,
  projectMemberSchema,
  request,
  siteSchema,
  threadSchema,
} from "./api";
import type { CommentMark, Project, ProjectMember, Site, Thread } from "./api";
import { SiteReviews } from "./SiteReviews";
import { Screenshot } from "./Screenshot";
import { ThreadHeader } from "./ThreadHeader";
import { ThreadGroups } from "./ThreadGroups";
import { Empty, Notice } from "./ui";

function groupReplies(comments: Thread["comments"]) {
  const commentIds = new Set(comments.map((comment) => comment.id));
  const replies = new Map<string, typeof comments>();
  for (const comment of comments) {
    if (comment.parentCommentId && commentIds.has(comment.parentCommentId)) {
      const group = replies.get(comment.parentCommentId) ?? [];
      group.push(comment);
      replies.set(comment.parentCommentId, group);
    }
  }
  return comments.flatMap((comment) =>
    comment.parentCommentId && commentIds.has(comment.parentCommentId)
      ? []
      : [comment, ...(replies.get(comment.id) ?? [])],
  );
}

export function Discussions({
  project,
  filters,
  userId,
}: {
  project: Project;
  filters: string;
  userId: string;
}) {
  const actualId = project.id;
  const filterState = useDiscussionFilters(filters);
  const {
    initialFilters,
    surface,
    setSurface,
    siteId,
    reviewId,
    setReviewId,
    status,
    search,
    assignee,
    archived,
    setArchived,
  } = filterState;
  const [siteRows, setSiteRows] = useState<Site[]>([]);
  const [siteError, setSiteError] = useState("");
  const [roster, setRoster] = useState<{
    projectId: string;
    members: ProjectMember[];
  }>();
  const [rosterError, setRosterError] = useState("");
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const pagesLoaded = useRef(1);
  const [threads, setThreads] = useState<Thread[]>([]);
  const [selected, setSelected] = useState(
    z.uuid().safeParse(initialFilters.get("thread")).data ?? "",
  );
  const initialThread = useRef(selected);

  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState<
    "reply" | "mark" | "remove" | "assign" | null
  >(null);
  const busy = pending !== null;
  const [confirm, setConfirm] = useState("");
  const [replyTarget, setReplyTarget] = useState("");
  const replyInput = useRef<HTMLTextAreaElement>(null);
  const detailTitle = useRef<HTMLHeadingElement>(null);
  const drafts = useRef(
    new Map<
      string,
      {
        body: string;
        fileKey: string;
        mentionId?: string;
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
  const canAssign = canManageProject(project.role);
  const participants = roster?.projectId === actualId ? roster.members : [];
  const candidates = participants.filter((member) =>
    canManageProject(member.effectiveRole ?? member.role),
  );
  useEffect(() => {
    if (!actualId || location.pathname !== "/") return;
    const url = new URL(location.href);
    const current = url.href;
    const sourceProject = url.searchParams.get("project");
    if (sourceProject && sourceProject !== actualId)
      url.searchParams.delete("thread");
    const values = {
      project: actualId,
      source: surface,
      status,
      site: surface === "site" ? siteId : "",
      review: surface === "site" ? reviewId : "",
      assignee: canAssign ? assignee : "",
    };
    for (const [key, value] of Object.entries(values)) {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    }
    if (url.href !== current) history.replaceState(history.state, "", url);
  }, [actualId, surface, siteId, reviewId, canAssign, assignee, status]);
  useEffect(() => {
    if (!actualId || !canAssign) return;
    const controller = new AbortController();
    setRosterError("");
    void request(
      `/projects/${actualId}/members`,
      z.array(projectMemberSchema),
      {
        signal: controller.signal,
      },
    )
      .then((members) => {
        if (!controller.signal.aborted)
          setRoster({
            projectId: actualId,
            members: members.filter((member) => member.active),
          });
      })
      .catch((error) => {
        if (!controller.signal.aborted) setRosterError(message(error));
      });
    return () => controller.abort();
  }, [actualId, canAssign]);
  const needsSites =
    surface === "site" || threads.some((item) => item.context.siteId);
  useEffect(() => {
    if (!needsSites) return;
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
  }, [actualId, needsSites]);
  const sitesById = new Map(siteRows.map((site) => [site.id, site]));
  const thread = threads.find((value) => value.id === selected);
  const comments = thread?.comments ?? [];
  const replyTo = comments.find((comment) => comment.id === replyTarget);
  const key = `${actualId}:${selected}:${replyTo?.id ?? ""}`;
  let current = drafts.current.get(key);
  if (!current) {
    current = {
      body: "",
      fileKey: crypto.randomUUID(),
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
  const activeLoad = useRef<AbortController | null>(null);
  const cancelLoad = useCallback(() => {
    activeLoad.current?.abort();
    activeLoad.current = null;
    setLoading(false);
  }, []);
  const load = useCallback(
    async (appendCursor?: string) => {
      if (!actualId) return;
      activeLoad.current?.abort();
      const controller = new AbortController();
      activeLoad.current = controller;
      const { signal } = controller;
      setLoading(true);
      try {
        const { loaded, cursor, count } = await loadThreadPages(
          {
            actualId,
            search,
            surface,
            siteId,
            reviewId,
            archived,
            assignee: canAssign ? assignee : "",
            status,
          },
          appendCursor ? 1 : pagesLoaded.current,
          appendCursor,
          signal,
        );
        const linkError = await includeLinkedThread(
          loaded,
          actualId,
          appendCursor ? "" : initialThread.current,
          reviewId,
          signal,
        );
        if (!signal.aborted) {
          setThreads((previous) =>
            appendCursor ? mergeThreads(previous, loaded) : loaded,
          );
          setNextCursor(cursor);
          pagesLoaded.current = appendCursor ? pagesLoaded.current + 1 : count;
          if (!appendCursor)
            setSelected((value) =>
              loaded.some((thread) => thread.id === value)
                ? value
                : (loaded[0]?.id ?? ""),
            );
          setError(linkError);
        }
      } catch (error) {
        if (!signal.aborted) setError(message(error));
      } finally {
        if (!signal.aborted) {
          activeLoad.current = null;
          setLoading(false);
        }
      }
    },
    [
      actualId,
      search,
      status,
      surface,
      siteId,
      reviewId,
      archived,
      assignee,
      canAssign,
    ],
  );
  useEffect(() => {
    pagesLoaded.current = 1;
    setThreads([]);
    setNextCursor(null);
    setLoading(true);
    const timer = window.setTimeout(() => void load(), search ? 200 : 0);
    return () => {
      activeLoad.current?.abort();
      clearTimeout(timer);
    };
  }, [load, search]);
  useEffect(() => {
    const refresh = () => {
      if (!document.hidden && !busy && !loading && pagesLoaded.current === 1)
        void load();
    };
    const interval = setInterval(refresh, 30000);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", refresh);
    };
  }, [load, busy, loading]);
  const orderedComments = groupReplies(comments);
  async function reply(event: FormEvent) {
    event.preventDefault();
    if (busy || !thread || !draft.trim()) return;
    setPending("reply");
    setError("");
    cancelLoad();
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
          body: {
            ...intent.prepared,
            parentCommentId: replyTo?.id,
            mentionId: intent.mentionId,
          },
        },
      );
      drafts.current.delete(key);
      renderDraft((value) => value + 1);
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
    cancelLoad();
    try {
      const updated = await request(
        `/v1/projects/${actualId}/comments/${id}/status`,
        threadSchema,
        { method: "PUT", body: { mark, checked } },
      );
      if (
        status &&
        !updated.comments.some((comment) => comment.status === status)
      ) {
        await load();
        return;
      }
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
    cancelLoad();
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
  async function assign(userId: string) {
    if (!thread || busy) return;
    setPending("assign");
    setError("");
    cancelLoad();
    try {
      const current = await request(
        `/v1/projects/${actualId}/threads/${thread.id}/assignee`,
        threadSchema,
        {
          method: "PATCH",
          body: { assigneeId: userId || null },
        },
      );
      if (assignee) await load();
      else
        setThreads((values) =>
          values.map((value) => (value.id === current.id ? current : value)),
        );
    } catch (error) {
      setError(message(error));
    } finally {
      setPending(null);
    }
  }
  function clearLinkedThread() {
    if (!initialThread.current) return;
    initialThread.current = "";
    const url = new URL(location.href);
    url.searchParams.delete("thread");
    history.replaceState(history.state, "", url);
  }

  return (
    <>
      <DiscussionFilters
        filters={filterState}
        siteRows={siteRows}
        canAssign={canAssign}
        candidates={candidates}
        busy={busy}
        loading={loading}
        load={load}
        clearLinkedThread={clearLinkedThread}
      />
      {surface === "site" && (
        <SiteReviews
          key={actualId + ":" + siteId}
          projectId={actualId}
          siteId={siteId}
          reviewId={reviewId}
          canManage={canAssign}
          select={(id) => {
            clearLinkedThread();
            setReviewId(id);
          }}
          archived={archived}
          setArchived={setArchived}
          refresh={() => load()}
        />
      )}
      {error && <Notice>{error}</Notice>}
      {surface === "site" && siteError && <Notice>{siteError}</Notice>}
      <div
        className={
          threads.length ? "review-layout" : "review-layout empty-review"
        }
      >
        <section className="thread-list" aria-label="Обсуждения">
          {threads.length ? (
            <ThreadGroups
              threads={threads}
              status={status}
              sites={sitesById}
              selected={selected}
              busy={busy}
              select={(id) => {
                if (id !== selected) clearLinkedThread();
                setSelected(id);
                setReplyTarget("");
                if (matchMedia("(max-width: 800px)").matches)
                  requestAnimationFrame(() => detailTitle.current?.focus());
              }}
            />
          ) : (
            <Empty
              title={
                loading
                  ? "Загрузка…"
                  : search || assignee || surface || status
                    ? "Ничего не найдено"
                    : "Нет обсуждений"
              }
            ></Empty>
          )}
          {nextCursor && (
            <button
              className="load-more"
              aria-busy={loading}
              disabled={loading || busy}
              onClick={() => void load(nextCursor)}
            >
              Загрузить ещё
            </button>
          )}
        </section>
        <section className="thread-detail" aria-label="Переписка">
          {thread ? (
            <>
              <ThreadHeader
                thread={thread}
                sitesById={sitesById}
                detailTitle={detailTitle}
                canAssign={canAssign}
                rosterReady={roster?.projectId === actualId}
                busy={busy}
                assign={assign}
                candidates={candidates}
                rosterError={rosterError}
                reviewId={reviewId}
                openReview={(id) => {
                  setSurface("site");
                  setReviewId(id);
                }}
              />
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
                      {comment.siteVersion && (
                        <span className="muted small">
                          Версия {comment.siteVersion}
                        </span>
                      )}
                      <time dateTime={comment.createdAt}>
                        {date(comment.createdAt)}
                      </time>
                    </header>
                    <p>{comment.body}</p>
                    {!comment.parentCommentId &&
                      comment.attachments.map((item) => (
                        <Screenshot
                          key={item.id}
                          projectId={actualId}
                          id={item.id}
                          width={item.width}
                          height={item.height}
                        />
                      ))}
                    {!comment.parentCommentId &&
                      !comment.attachments.length &&
                      comment.captureState === "failed" && (
                        <span className="muted small">
                          Автоматический снимок не получен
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
                        if (
                          thread.reviewClosed ||
                          comment.canSetStatus === false
                        ) {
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
                      {!thread.reviewClosed && !comment.parentCommentId && (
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
              {!thread.reviewClosed && (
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
                  {canAssign &&
                    participants.some((person) => person.id !== userId) && (
                      <label>
                        Упомянуть участника
                        <select
                          disabled={busy}
                          value={intent.mentionId ?? ""}
                          onChange={(e) => {
                            intent.mentionId = e.target.value || undefined;
                            setDraft(draft);
                          }}
                        >
                          <option value="">Не упоминать</option>
                          {participants
                            .filter((person) => person.id !== userId)
                            .map((person) => (
                              <option key={person.id} value={person.id}>
                                {person.name}
                              </option>
                            ))}
                        </select>
                      </label>
                    )}
                  {!replyTo && (
                    <label className="file-label">
                      Добавить снимок
                      <input
                        key={key + ":" + intent.fileKey}
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        disabled={busy}
                        onChange={(event) =>
                          setFile(event.target.files?.[0] ?? null)
                        }
                      />
                    </label>
                  )}
                  {!replyTo && file && (
                    <span className="small muted">{file.name}</span>
                  )}
                  <button
                    className="primary"
                    aria-busy={pending === "reply"}
                    disabled={busy || !draft.trim()}
                  >
                    {pending === "reply" ? "Отправка…" : "Отправить ответ"}
                  </button>
                </form>
              )}
            </>
          ) : threads.length ? (
            <Empty title="Выберите обсуждение" />
          ) : null}
        </section>
      </div>
    </>
  );
}
