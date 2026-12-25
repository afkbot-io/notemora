import type { CommentMark, ReviewComment } from "./contracts";
import { action, element } from "./widget-elements";

interface CommentPanel {
  comments: ReviewComment[];
  closed: boolean;
  confirmation: string;
  image: (id: string) => HTMLElement;
  setMark: (id: string, mark: CommentMark, checked: boolean) => Promise<void>;
  remove: (id: string) => Promise<void>;
  confirmRemoval: (id: string) => void;
  reply: (comment: ReviewComment) => void;
}

/** Показывает ответы сразу за родителем, сохраняя видимость ответов на удалённые сообщения. */
export function appendComments(
  body: HTMLElement,
  {
    comments,
    closed,
    confirmation,
    image,
    setMark,
    remove,
    confirmRemoval,
    reply,
  }: CommentPanel,
) {
  const ids = new Set(comments.map((comment) => comment.id));
  const replies = new Map<string, ReviewComment[]>();
  for (const comment of comments) {
    if (comment.parentCommentId && ids.has(comment.parentCommentId)) {
      const group = replies.get(comment.parentCommentId) ?? [];
      group.push(comment);
      replies.set(comment.parentCommentId, group);
    }
  }
  for (const comment of comments) {
    if (comment.parentCommentId && ids.has(comment.parentCommentId)) continue;
    body.append(renderComment(comment));
    for (const reply of replies.get(comment.id) ?? [])
      body.append(renderComment(reply));
  }
  function renderComment(comment: ReviewComment) {
    const article = element("article", "", "message");
    if (comment.parentCommentId) article.classList.add("message-reply");
    const heading = element("header");
    heading.append(
      element("strong", comment.author.name),
      element(
        "span",
        new Date(comment.createdAt).toLocaleString("ru-RU"),
        "muted",
      ),
    );
    article.append(heading, element("p", comment.body));
    if (!comment.parentCommentId) {
      for (const file of comment.attachments) article.append(image(file.id));
      if (!comment.attachments.length)
        article.append(
          element(
            "span",
            comment.captureState === "failed"
              ? "Снимок не получен"
              : "Без нового снимка",
            "muted",
          ),
        );
    }
    const actions = element("div", "", "comment-actions");
    for (const [mark, label] of [
      ["fixed", "Исправлено"],
      ["confirmed", "Подтверждено"],
    ] as const) {
      if (comment.canSetStatus === false) {
        if (comment.status === mark)
          actions.append(element("span", label, "muted"));
        continue;
      }
      const fixed =
        comment.status === "fixed" || comment.status === "confirmed";
      const pressed = mark === "fixed" ? fixed : comment.status === "confirmed";
      const button = action(
        label,
        () => void setMark(comment.id, mark, !pressed),
        "comment-mark",
      );
      const glyph = element("span", pressed ? "✓" : "☐", "mark-icon");
      glyph.setAttribute("aria-hidden", "true");
      button.prepend(glyph);
      button.dataset.focus = `mark-${comment.id}-${mark}`;
      button.setAttribute("aria-pressed", String(pressed));
      button.disabled = mark === "confirmed" && !fixed;
      actions.append(button);
    }
    if (!comment.parentCommentId && !closed) {
      actions.append(action("Ответить", () => reply(comment), "link"));
    }
    article.append(actions);
    const footer = element("footer");
    footer.append(
      element(
        "span",
        "До " + new Date(comment.expiresAt).toLocaleDateString("ru-RU"),
      ),
    );
    if (comment.canDelete) {
      if (confirmation === comment.id) {
        const buttons = element("div", "", "inline");
        buttons.append(
          action("Удалить", () => void remove(comment.id)),
          action("Отмена", () => {
            confirmRemoval("");
          }),
        );
        footer.append(buttons);
      } else
        footer.append(
          action(
            "Удалить",
            () => {
              confirmRemoval(comment.id);
            },
            "link danger",
          ),
        );
    }
    article.append(footer);
    return article;
  }
}
