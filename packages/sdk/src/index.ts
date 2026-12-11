import styles from "./widget.css?inline";
import {
  anchorFor,
  elementAt,
  locate,
  renderedChildren,
  renderedParent,
  safePageUrl,
  visibleRect,
} from "./anchors";
import { createHighlighter } from "./highlight";
import {
  publishedSiteSession,
  resumeRedirectSignIn,
  signIn,
  startRedirectSignIn,
} from "./authorization";
import type { WidgetSession } from "./authorization";
import { ReviewClient, ReviewError } from "./client";
import type { MessageInput } from "./client";
import { capture } from "./capture";
import { placeToolbar } from "./toolbar";
import {
  savedSitePath,
  sectionPath,
  sitePath,
  siteThreadId,
  SITE_THREAD_PARAM,
  SITE_VIEW_PARAM,
} from "./site-route";
import type { Capture } from "./capture";
import type {
  CommentMark,
  ReviewAnchor,
  ReviewComment,
  ReviewContext,
  ReviewThread,
} from "./contracts";

export { ReviewClient, ReviewError } from "./client";
export { createProof } from "./authorization";
export { safePageUrl } from "./anchors";
export * from "./contracts";

export interface ReviewOptions {
  serviceUrl: string;
  projectId: string;
  surface: ReviewContext["surface"];
  /** URL сессии для виджета в sandbox опубликованного сайта. */
  siteSessionPath?: string;
  build?: string;
  commitSha?: string;
  page?: () => { key: string; title: string };
  screenshots?: boolean;
  /** Скрыть локальную панель кнопок, если команды предоставляет хост (Storybook manager). */
  toolbar?: boolean;
}
export interface ReviewWidget {
  destroy(): void;
  open(): void;
  signIn(): Promise<void>;
  toggle(): void;
  pick(): void;
  setEnabled(enabled: boolean): void;
  /** Перечитывает логический экран SPA без повторного входа и без потери черновиков. */
  refreshContext(): void;
}
interface Draft {
  body: string;
  requestId: string;
  shot?: Promise<Capture | null>;
  uploaded?: string[];
  prepared?: MessageInput;
}
interface Selection {
  anchor: ReviewAnchor;
  context: ReviewContext;
  threadId?: string;
  replyTo?: ReviewComment;
}

const element = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text = "",
  className = "",
) => {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
};
const action = (text: string, callback: () => void, className = "") => {
  const node = element("button", text, className);
  node.type = "button";
  node.addEventListener("click", callback);
  return node;
};
const iconPaths = {
  comment:
    "M19 14a3 3 0 0 1-3 3H9l-5 4V6a3 3 0 0 1 3-3h9a3 3 0 0 1 3 3Z M8 8h7 M8 12h5",
  target:
    "M8 3H4a1 1 0 0 0-1 1v4 M16 3h4a1 1 0 0 1 1 1v4 M21 16v4a1 1 0 0 1-1 1h-4 M8 21H4a1 1 0 0 1-1-1v-4 M12 8v8 M8 12h8",
  close: "m6 6 12 12 M18 6 6 18",
  back: "m10 5-7 7 7 7 M3 12h18",
  up: "m6 15 6-6 6 6",
  down: "m6 9 6 6 6-6",
  check: "m5 12 4 4L19 6",
  logout: "M9 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4 M13 8l4 4-4 4 M8 12h13",
};
const icon = (name: keyof typeof iconPaths) => {
  const node = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  node.setAttribute("viewBox", "0 0 24 24");
  node.setAttribute("fill", "none");
  node.setAttribute("stroke", "currentColor");
  node.setAttribute("stroke-width", "1.8");
  node.setAttribute("stroke-linecap", "round");
  node.setAttribute("stroke-linejoin", "round");
  node.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(node.namespaceURI, "path");
  path.setAttribute("d", iconPaths[name]);
  node.append(path);
  return node;
};

/** Монтирует изолированный виджет. destroy отменяет HTTP, наблюдатели, таймеры, popup и освобождает blob URL. */
export function initReview(options: ReviewOptions): ReviewWidget {
  const service = new URL(options.serviceUrl);
  if (
    service.pathname !== "/" ||
    service.search ||
    service.hash ||
    service.username ||
    (service.protocol !== "https:" &&
      !(
        service.protocol === "http:" &&
        (["127.0.0.1", "localhost", "[::1]"].includes(service.hostname) ||
          service.hostname.endsWith(".localhost"))
      ))
  )
    throw new Error("Укажите HTTPS origin Notemora либо локальный loopback");
  if (document.querySelector("[data-review-widget]"))
    throw new Error("Виджет Notemora уже подключён");
  const controller = new AbortController();
  const { signal } = controller;
  const host = element("div");
  host.setAttribute("data-review-widget", "");
  host.style.cssText =
    "position:fixed;inset:0;pointer-events:none;z-index:2147483600;";
  const shadow = host.attachShadow({ mode: "open" });
  const sheet = element("style", styles);
  const ui = element("div");
  const geometry = element("div", "", "geometry");
  shadow.append(sheet, geometry, ui);
  const pickerControls = element("div", "", "picker-controls");
  pickerControls.setAttribute("role", "group");
  pickerControls.setAttribute("aria-label", "Уточнить элемент");
  const parentButton = pickerButton("up", "Родительский элемент", () =>
    stepPicker("ArrowUp"),
  );
  const childButton = pickerButton("down", "Дочерний элемент", () =>
    stepPicker("ArrowDown"),
  );
  pickerControls.append(
    parentButton,
    childButton,
    pickerButton("check", "Подтвердить выбор элемента", () => {
      const target = pickTarget();
      if (target) chooseTarget(target, pointerPoint);
    }),
  );
  const highlighter = createHighlighter(shadow, pickerControls);
  document.body.append(host);
  let enabled = true;
  let session: WidgetSession | undefined;
  let draftOwner = "";
  let active = false,
    panel = false,
    picking = false,
    busy: "login" | "logout" | "send" | "mark" | "remove" | null = null,
    loading = false,
    destroyed = false,
    frame = 0,
    revision = 0,
    allPages = false,
    search = "",
    error = "",
    confirmation = "";
  let threads: ReviewThread[] = [];
  let selected: Selection | undefined;
  let swallowClickUntil = 0;
  let highlightFrame = 0;
  let pointerPoint: { x: number; y: number } | undefined;
  let focusedTarget: Element | undefined;
  let navigatedTarget: Element | undefined;
  let pickerControlBase: Element | undefined;
  let reveal: { key: string; pageKey: string; panelLeft: boolean } | undefined;
  let revealTimer: ReturnType<typeof setTimeout> | undefined;
  let blockWait: ReturnType<typeof setTimeout> | undefined;
  let navigation: string | undefined;
  let pageKey = pageIdentity(context());
  const initialThread = options.siteSessionPath
    ? new URL(location.href).searchParams.get(SITE_THREAD_PARAM)
    : null;
  let pendingThread =
    initialThread && siteThreadId.test(initialThread) ? initialThread : null;
  let linkedLoading = Boolean(pendingThread);
  let linkedThread: ReviewThread | undefined;
  if (pendingThread) active = panel = true;
  const drafts = new Map<string, Draft>();
  const blobUrls = new Map<string, string>();
  const imageRequests = new Map<string, Promise<string>>();
  const client = new ReviewClient(
    service.origin,
    options.projectId,
    () => session?.accessToken,
  );
  function context(): ReviewContext {
    const provided = options.page?.();
    const url = new URL(location.href);
    const storyId = url.searchParams.get("id");
    let key = url.pathname;
    if (options.surface === "storybook" && storyId) {
      key = storyId;
    } else if (options.surface === "site") {
      if (
        key.endsWith("/iframe.html") &&
        /^[a-z0-9_-]{1,160}$/i.test(storyId ?? "")
      ) {
        key += "?id=" + storyId;
      } else {
        key += url.hash.match(/^#!?\/[^?#]*/)?.[0] ?? "";
      }
    }
    return {
      surface: options.surface,
      pageKey: (provided?.key ?? key).slice(0, 300),
      pageTitle:
        (provided?.title ?? document.title ?? "Страница").slice(0, 300) ||
        "Страница",
      build: options.build ?? "",
      commitSha: options.commitSha ?? "",
      viewport: { width: innerWidth, height: innerHeight },
      locale: document.documentElement.lang || "ru",
      url: safePageUrl(location.href),
      sitePath: options.siteSessionPath ? sitePath(url) : undefined,
    };
  }
  function pageIdentity(page: ReviewContext) {
    return page.sitePath ?? page.pageKey;
  }
  function samePage(saved: ReviewContext, current: ReviewContext) {
    return saved.sitePath && current.sitePath
      ? saved.sitePath === current.sitePath
      : saved.sitePath === undefined && saved.pageKey === current.pageKey;
  }
  function currentKey() {
    return selected
      ? pageIdentity(selected.context) + "\n" + selected.anchor.key
      : "";
  }
  function draftKey() {
    const key = currentKey();
    return selected?.replyTo ? JSON.stringify([key, selected.replyTo.id]) : key;
  }
  function draft() {
    const key = draftKey();
    let value = drafts.get(key);
    if (!value) {
      value = { body: "", requestId: crypto.randomUUID() };
      drafts.set(key, value);
    }
    return value;
  }
  function live() {
    const data =
      linkedThread && !threads.some(({ id }) => id === linkedThread?.id)
        ? [linkedThread, ...threads]
        : threads;
    return data
      .map((thread) => ({
        ...thread,
        comments: thread.comments.filter(
          (comment) => Date.parse(comment.expiresAt) > Date.now(),
        ),
      }))
      .filter((thread) => thread.comments.length);
  }
  function failure(value: unknown) {
    if (signal.aborted) return;
    error = value instanceof Error ? value.message : "Действие не выполнено";
    if (value instanceof ReviewError && value.status === 401) {
      session = undefined;
      threads = [];
      linkedThread = undefined;
      selected = undefined;
      clearImages();
    }
    render();
  }
  function clearImages() {
    for (const url of blobUrls.values()) URL.revokeObjectURL(url);
    blobUrls.clear();
    imageRequests.clear();
  }
  async function loadLinkedThread() {
    const id = pendingThread;
    if (!id) return;
    pendingThread = null;
    const account = session?.user.id;
    try {
      const found = await client.getThread(id, signal);
      if (destroyed || account !== session?.user.id || !panel || selected)
        return;
      linkedThread = found;
      selected = { anchor: found.anchor, context: found.context, threadId: id };
      requestAnimationFrame(() => {
        if (!destroyed && panel && selected?.threadId === id) showBlock(true);
      });
    } catch (value) {
      if (!destroyed && panel && !selected) failure(value);
    } finally {
      linkedLoading = false;
      render();
    }
  }
  async function load() {
    if (!enabled || !session || busy || loading || destroyed) return;
    const current = ++revision;
    loading = true;
    error = "";
    render();
    try {
      if (
        options.surface === "site" &&
        Date.parse(session.expiresAt) <= Date.now() + 60_000
      )
        session = await publishedSiteSession(signal, options.siteSessionPath);
      void loadLinkedThread();
      const merge = (data: ReviewThread[]) => {
        if (current !== revision || destroyed) return;
        const shown = new Set(data.map(({ id }) => id));
        if (linkedThread && shown.has(linkedThread.id))
          linkedThread = undefined;
        threads = [...data, ...threads.filter(({ id }) => !shown.has(id))];
        render();
      };
      const data = await client.list(options.surface, signal, merge);
      if (current !== revision || destroyed) return;
      threads = data;
      if (selected) {
        const found = data.find(
          (thread) =>
            thread.id === selected?.threadId ||
            (selected &&
              samePage(thread.context, selected.context) &&
              thread.anchor.key === selected.anchor.key),
        );
        if (found) selected.threadId = found.id;
      }
    } catch (value) {
      if (current === revision) failure(value);
    } finally {
      if (current === revision && !destroyed) {
        loading = false;
        render();
      }
    }
  }
  async function completeLogin(result: Promise<WidgetSession | void>) {
    busy = "login";
    error = "";
    render();
    try {
      const next = await result;
      if (!next || signal.aborted) return;
      if (draftOwner && draftOwner !== next.user.id) drafts.clear();
      draftOwner = next.user.id;
      session = next;
    } catch (value) {
      failure(value);
    } finally {
      busy = null;
      if (!destroyed) {
        render();
        if (session) await load();
      }
    }
  }
  async function login() {
    if (busy || !enabled || signal.aborted) return;
    if (options.surface === "site")
      return completeLogin(
        publishedSiteSession(signal, options.siteSessionPath),
      );
    const start = window.top === window ? startRedirectSignIn : signIn;
    await completeLogin(start(service.origin, options.projectId, signal));
  }
  async function logout() {
    if (busy || !session) return;
    busy = "logout";
    try {
      const response = await fetch(
        new URL("/api/auth/widget-session", service.origin),
        {
          method: "DELETE",
          credentials: "omit",
          headers: { Authorization: `Bearer ${session.accessToken}` },
          signal,
        },
      );
      if (!response.ok && response.status !== 401)
        throw new Error("Не удалось завершить сессию. Повторите.");
      session = undefined;
      threads = [];
      linkedThread = undefined;
      loading = false;
      ++revision;
      drafts.clear();
      draftOwner = "";
      selected = undefined;
      clearImages();
    } catch (value) {
      failure(value);
    } finally {
      busy = null;
      render();
    }
  }
  function beginCapture(value: Draft, anchor: ReviewAnchor) {
    const page = context();
    if (
      value.shot ||
      options.screenshots === false ||
      !selected ||
      !samePage(selected.context, page)
    )
      return;
    value.shot = capture(anchor, true, Boolean(options.siteSessionPath))
      .then((shot) =>
        pageIdentity(page) === pageIdentity(context()) ? shot : null,
      )
      .catch(() => null);
  }
  function choose(selection: Selection) {
    pageKey = pageIdentity(context());
    selected = selection;
    panel = true;
    picking = false;
    error = "";
    if (!selection.threadId) beginCapture(draft(), selection.anchor);
    render();
    shadow.querySelector("textarea")?.focus();
  }
  async function send() {
    if (!selected || busy || !draft().body.trim()) return;
    const selection = selected;
    const parentCommentId = selection.replyTo?.id;
    const value = draft();
    const intentKey = draftKey();
    busy = "send";
    ++revision;
    error = "";
    loading = false;
    render();
    try {
      if (!value.prepared) {
        beginCapture(value, selection.anchor);
        const shot = await value.shot;
        if (shot && !value.uploaded) {
          const file = await client.upload(shot.blob, shot.context, signal);
          value.uploaded = [file.id];
        }
        value.prepared = {
          body: value.body,
          requestId: value.requestId,
          attachmentIds: value.uploaded ?? [],
          captureState: value.uploaded?.length
            ? "captured"
            : !value.shot
              ? "none"
              : "failed",
        };
      }
      const result = selection.threadId
        ? await client.reply(
            selection.threadId,
            { ...value.prepared, parentCommentId },
            signal,
          )
        : await client.create(
            {
              ...value.prepared,
              context: selection.context,
              anchor: selection.anchor,
            },
            signal,
          );
      threads = [
        ...threads.filter((thread) => thread.id !== result.id),
        result,
      ];
      selected = samePage(selection.context, context())
        ? { ...selection, threadId: result.id, replyTo: undefined }
        : undefined;
      drafts.delete(intentKey);
    } catch (value) {
      failure(value);
    } finally {
      busy = null;
      render();
    }
  }
  async function setMark(id: string, mark: CommentMark, checked: boolean) {
    if (busy) return;
    busy = "mark";
    loading = false;
    error = "";
    ++revision;
    render();
    try {
      const updated = await client.setCommentMark(id, mark, checked, signal);
      threads = threads.map((thread) =>
        thread.id === updated.id ? updated : thread,
      );
    } catch (value) {
      failure(value);
    } finally {
      busy = null;
      render();
    }
  }
  async function remove(id: string) {
    if (busy) return;
    busy = "remove";
    loading = false;
    ++revision;
    try {
      await client.remove(id, signal);
      if (linkedThread)
        linkedThread = {
          ...linkedThread,
          comments: linkedThread.comments.filter(
            (comment) => comment.id !== id,
          ),
        };
      threads = threads
        .map((thread) => ({
          ...thread,
          comments: thread.comments.filter((comment) => comment.id !== id),
        }))
        .filter((thread) => thread.comments.length);
      confirmation = "";
      if (selected?.replyTo?.id === id) selected.replyTo = undefined;
      if (
        selected?.threadId &&
        !threads.some((thread) => thread.id === selected?.threadId)
      )
        selected = undefined;
      error = "";
    } catch (value) {
      failure(value);
    } finally {
      busy = null;
      render();
    }
  }
  function openSiteThread(
    path: string | undefined,
    threadId: string | undefined,
  ) {
    if (
      !options.siteSessionPath ||
      !path?.startsWith("/") ||
      !threadId ||
      !siteThreadId.test(threadId)
    )
      return false;
    const current = new URL(location.href);
    const viewId = current.searchParams.get(SITE_VIEW_PARAM);
    const candidate = new URL(path, current.origin);
    const route = sitePath(candidate);
    if (
      !viewId ||
      !route ||
      candidate.origin !== current.origin ||
      route === sitePath(current)
    )
      return false;
    const destination = new URL(route, current.origin);
    navigation = route;
    blockWait = setTimeout(() => {
      clearBlockWait();
      error = "Страница ещё не открылась. Повторите переход.";
      render();
    }, 10_000);
    render();
    const currentRoute = new URL(sitePath(current) ?? "/", current.origin);
    if (
      currentRoute.pathname === destination.pathname &&
      currentRoute.search === destination.search
    ) {
      location.hash = destination.hash;
      return true;
    }
    const internal = new URLSearchParams({
      [SITE_VIEW_PARAM]: viewId,
      [SITE_THREAD_PARAM]: threadId,
    });
    destination.search += (destination.search ? "&" : "?") + internal;
    location.assign(destination.href);
    return true;
  }
  function revealable(node: Element) {
    const accordions: HTMLDetailsElement[] = [];
    let child: Element | undefined;
    for (
      let ancestor: Element | null = node;
      ancestor;
      ancestor = renderedParent(ancestor)
    ) {
      if (ancestor.matches('[hidden],[inert],[aria-hidden="true"]'))
        return false;
      if (
        child &&
        ancestor instanceof HTMLDetailsElement &&
        !ancestor.open &&
        ancestor.querySelector(":scope > summary") !== child
      ) {
        accordions.unshift(ancestor);
      }
      child = ancestor;
    }
    for (const accordion of accordions) accordion.open = true;
    return Boolean(
      node.getClientRects().length &&
      getComputedStyle(node).visibility === "visible",
    );
  }
  function showBlock(afterNavigation = false) {
    clearBlockWait();
    const selection = selected;
    if (!selection) return;
    const current = context();
    if (!samePage(selection.context, current)) {
      if (openSiteThread(savedSitePath(selection.context), selection.threadId))
        return;
      error = "Откройте исходную страницу: " + selection.context.pageTitle;
      render();
      return;
    }
    const identity = pageIdentity(current);
    const deadline = performance.now() + 2500;
    const attempt = () => {
      if (
        destroyed ||
        !enabled ||
        !active ||
        !panel ||
        selected !== selection ||
        pageIdentity(context()) !== identity
      ) {
        clearBlockWait();
        render();
        return;
      }
      const node = locate(selection.anchor);
      if (node && revealable(node)) {
        revealBlock(node, identity);
        return;
      }
      if (
        node &&
        !selection.context.sitePath &&
        openSiteThread(sectionPath(node), selection.threadId)
      ) {
        return;
      }
      if ((!node || afterNavigation) && performance.now() < deadline) {
        const first = blockWait === undefined;
        blockWait = setTimeout(attempt, 120);
        if (first) {
          error = "";
          render();
        }
        return;
      }
      clearBlockWait();
      error = node
        ? "Блок сейчас скрыт на странице."
        : "Блок не найден в этой версии. Исходный снимок сохранён.";
      render();
    };
    attempt();
  }
  function clearBlockWait() {
    clearTimeout(blockWait);
    blockWait = undefined;
    navigation = undefined;
  }
  function revealBlock(node: Element, identity: string) {
    cancelReveal();
    reveal = {
      key: currentKey(),
      pageKey: identity,
      panelLeft: node.getBoundingClientRect().left > innerWidth * 0.55,
    };
    picking = false;
    error = "";
    render();
    const behavior = matchMedia("(prefers-reduced-motion: reduce)").matches
      ? "instant"
      : "smooth";
    node.scrollIntoView({
      block: "center",
      inline: "nearest",
      behavior,
    });
    if (matchMedia("(max-width: 600px)").matches) {
      requestAnimationFrame(() => {
        if (!reveal || reveal.key !== currentKey()) return;
        const top = node.getBoundingClientRect().top + scrollY;
        window.scrollTo({ top: top - innerHeight * 0.21, behavior });
      });
    }
    revealTimer = setTimeout(() => finishReveal(), 3000);
  }
  function cancelReveal() {
    clearBlockWait();
    if (revealTimer !== undefined) clearTimeout(revealTimer);
    revealTimer = undefined;
    reveal = undefined;
  }
  function finishReveal() {
    cancelReveal();
    render();
  }
  function queueHighlight() {
    if (!highlightFrame && !destroyed)
      highlightFrame = requestAnimationFrame(drawHighlight);
  }
  function clearPointer() {
    if (
      !pointerPoint &&
      !focusedTarget &&
      !navigatedTarget &&
      !pickerControlBase
    )
      return;
    pointerPoint = undefined;
    focusedTarget = undefined;
    navigatedTarget = undefined;
    pickerControlBase = undefined;
    queueHighlight();
  }
  function movePicker(x: number, y: number) {
    if (!pickerControlBase && pointerPoint?.x === x && pointerPoint.y === y)
      return;
    pointerPoint = { x, y };
    focusedTarget = undefined;
    navigatedTarget = undefined;
    pickerControlBase = undefined;
    queueHighlight();
  }
  function pickBase() {
    const node =
      pickerControlBase ??
      (pointerPoint
        ? elementAt(pointerPoint.x, pointerPoint.y)
        : focusedTarget);
    return node?.isConnected && node !== host ? node : null;
  }
  function pickTarget() {
    return navigatedTarget?.isConnected ? navigatedTarget : pickBase();
  }
  function pickerButton(
    name: "up" | "down" | "check",
    label: string,
    run: () => void,
  ) {
    const button = action("", run, "icon-button");
    button.setAttribute("aria-label", label);
    button.title = label;
    button.append(icon(name));
    return button;
  }
  function stepPicker(key: string) {
    navigatedTarget = navigatePicker(key) ?? navigatedTarget;
    queueHighlight();
  }
  function navigatePicker(key: string) {
    const base = pickBase();
    const current = pickTarget() ?? document.body;
    if (key === "ArrowUp") {
      for (
        let parent = renderedParent(current);
        parent;
        parent = renderedParent(parent)
      )
        if (visibleRect(parent)) return parent;
    } else if (key === "ArrowDown") {
      for (let child = base; child; child = renderedParent(child))
        if (renderedParent(child) === current && visibleRect(child))
          return child;
      return renderedChildren(current).find(visibleRect);
    } else {
      const parent = renderedParent(current);
      if (!parent) return;
      const siblings = renderedChildren(parent);
      const step = key === "ArrowLeft" ? -1 : 1;
      for (
        let index = siblings.indexOf(current) + step;
        index >= 0 && index < siblings.length;
        index += step
      ) {
        const sibling = siblings[index];
        if (sibling && visibleRect(sibling)) return sibling;
      }
    }
  }
  function drawHighlight() {
    if (highlightFrame) cancelAnimationFrame(highlightFrame);
    highlightFrame = 0;
    if (!enabled || !active || !session) return highlighter.hide();
    if (picking) {
      const target = pickTarget();
      if (target) {
        parentButton.disabled = !navigatePicker("ArrowUp");
        childButton.disabled = !navigatePicker("ArrowDown");
        return highlighter.show(target, "pick", pickBase());
      }
    } else if (selected && samePage(selected.context, context())) {
      const node = locate(selected.anchor);
      if (node) return highlighter.show(node, reveal ? "reveal" : "selected");
    }
    highlighter.hide();
  }
  function pointerMove(event: PointerEvent) {
    if (picking && highlighter.isPickerControl(event)) {
      pickerControlBase ??= pickBase() ?? undefined;
      return;
    }
    if (!enabled || !picking || busy || inside(event)) return clearPointer();
    movePicker(event.clientX, event.clientY);
  }
  function focusTarget(event: FocusEvent) {
    if (
      !enabled ||
      !picking ||
      inside(event) ||
      !(event.target instanceof Element)
    )
      return;
    focusedTarget =
      event.composedPath().find((node) => node instanceof Element) ??
      event.target;
    pointerPoint = undefined;
    navigatedTarget = undefined;
    pickerControlBase = undefined;
    queueHighlight();
  }
  function pointerOut(event: PointerEvent) {
    if (!event.relatedTarget) clearPointer();
  }
  function queueGeometry() {
    if (!frame && !destroyed) frame = requestAnimationFrame(drawGeometry);
  }
  function positionToolbar() {
    if (!enabled || (active && !options.siteSessionPath)) return;
    const toolbar = shadow.querySelector<HTMLElement>(".toolbar");
    if (!toolbar) return;
    toolbar.style.top = "";
    const top = Number.parseFloat(getComputedStyle(toolbar).top) || 12;
    const bounds = toolbar.getBoundingClientRect();
    const actions = active
      ? []
      : Array.from(
          document.querySelectorAll(
            'button,a[href],input,textarea,select,[role="button"]',
          ),
        )
          .map(visibleRect)
          .filter((rect) => rect !== null);
    if (options.siteSessionPath) {
      // Переключатель версий расположен в родительской странице, вне sandbox.
      actions.push({
        left: 0,
        top,
        width: innerWidth <= 600 ? 116 : 180,
        height: 50,
      });
    }
    const position = placeToolbar(
      bounds,
      { width: innerWidth, height: innerHeight },
      top,
      actions,
    );
    toolbar.style.left = `${position.left}px`;
    toolbar.style.right = "auto";
    toolbar.style.top = `${position.top}px`;
  }
  function drawGeometry() {
    frame = 0;
    geometry.replaceChildren();
    positionToolbar();
    drawHighlight();
    if (!enabled || !active || !session || picking) return;
    const current = context();
    for (const thread of live().filter((thread) =>
      samePage(thread.context, current),
    )) {
      const node = locate(thread.anchor);
      const rect = node && visibleRect(node);
      if (!rect) continue;
      const outline = element("div", "", "outline");
      outline.style.cssText = `left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px;`;
      const pin = action(
        String(thread.comments.length),
        () =>
          choose({
            anchor: thread.anchor,
            context: thread.context,
            threadId: thread.id,
          }),
        "pin",
      );
      pin.title = "Открыть обсуждение: " + thread.anchor.label;
      pin.setAttribute("aria-label", pin.title);
      pin.style.cssText = `left:${Math.max(4, Math.min(innerWidth - 36, rect.left + rect.width - 15))}px;top:${Math.max(4, rect.top - 15)}px;`;
      geometry.append(outline, pin);
    }
  }
  function image(id: string) {
    const link = element("a", "", "snapshot");
    link.target = "_blank";
    link.rel = "noreferrer";
    link.setAttribute("aria-label", "Открыть снимок");
    const node = element("img");
    node.alt = "Снимок интерфейса";
    node.loading = "lazy";
    node.decoding = "async";
    link.append(node);
    const open = (url: string) => {
      link.href = url;
      node.src = url;
    };
    const cached = blobUrls.get(id);
    if (cached) {
      open(cached);
      return link;
    }
    let pending = imageRequests.get(id);
    if (!pending) {
      const request = client
        .image(id, signal)
        .then((blob) => {
          if (imageRequests.get(id) !== request)
            throw new Error("Сессия снимка завершилась");
          const url = URL.createObjectURL(blob);
          blobUrls.set(id, url);
          return url;
        })
        .finally(() => {
          if (imageRequests.get(id) === request) imageRequests.delete(id);
        });
      imageRequests.set(id, request);
      pending = request;
    }
    void pending.then(open).catch(() => {
      link.replaceWith(element("span", "Снимок недоступен", "muted"));
    });
    return link;
  }
  function render() {
    if (destroyed) return;
    if (
      reveal &&
      (!enabled ||
        !active ||
        picking ||
        !panel ||
        reveal.key !== currentKey() ||
        reveal.pageKey !== pageIdentity(context()))
    )
      cancelReveal();
    if ((!panel || !selected) && blockWait !== undefined) clearBlockWait();
    if (!picking) clearPointer();
    geometry.hidden = picking;
    host.hidden = !enabled;
    if (!enabled) {
      ui.replaceChildren();
      geometry.replaceChildren();
      highlighter.hide();
      return;
    }
    const visibleThreads = live();
    const selectedThread = selected?.threadId
      ? visibleThreads.find(({ id }) => id === selected?.threadId)
      : undefined;
    const count = visibleThreads.reduce(
      (total, thread) => total + thread.comments.length,
      0,
    );
    const focused = shadow.activeElement;
    const focusName =
      focused instanceof HTMLElement ? focused.dataset.focus : undefined;
    const selectionStart =
      focused instanceof HTMLTextAreaElement ||
      focused instanceof HTMLInputElement
        ? focused.selectionStart
        : null;
    const previousBody = ui.querySelector<HTMLElement>(".panel > .body");
    const previousDiscussion = previousBody?.dataset.discussion;
    const scrollTop = previousBody?.scrollTop ?? 0;
    ui.replaceChildren();
    const toolbar = element("div", "", "toolbar");
    toolbar.setAttribute("role", "toolbar");
    toolbar.setAttribute("aria-label", "Режим комментариев");
    const commentsLabel = "Комментарии" + (session ? " · " + count : "");
    const commentsButton = action(
      "Комментарии",
      () => {
        active = !active;
        panel = active;
        picking = false;
        render();
      },
      active && !picking ? "primary" : "",
    );
    commentsButton.prepend(icon("comment"));
    commentsButton.setAttribute("aria-label", commentsLabel);
    commentsButton.setAttribute("aria-pressed", String(active));
    commentsButton.setAttribute("aria-expanded", String(panel && !picking));
    if (session) commentsButton.append(element("span", String(count), "count"));
    toolbar.append(commentsButton);
    if (active && session) {
      const picker = action(
        picking ? "Отменить выбор" : "Выбрать блок",
        () => {
          if (!busy) {
            picking = !picking;
            panel = !picking;
            render();
          }
        },
        picking ? "primary" : "",
      );
      picker.prepend(icon(picking ? "close" : "target"));
      picker.setAttribute(
        "aria-label",
        picking ? "Отменить выбор" : "Выбрать блок · C",
      );
      picker.setAttribute("aria-pressed", String(picking));
      picker.setAttribute("aria-keyshortcuts", "C");
      if (!picking) {
        const shortcut = element("kbd", "C");
        shortcut.setAttribute("aria-hidden", "true");
        picker.append(shortcut);
      }
      toolbar.append(picker);
    }
    if (options.toolbar !== false) ui.append(toolbar);
    if (picking)
      ui.append(element("div", "Выберите элемент · Esc — отмена", "pick-hint"));
    if (panel && !picking) {
      const pane = element("section", "", reveal ? "panel revealing" : "panel");
      pane.classList.toggle("revealing-left", Boolean(reveal?.panelLeft));
      pane.setAttribute("role", "dialog");
      pane.setAttribute("aria-label", "Комментарии к интерфейсу");
      const header = element("header");
      header.append(
        element("strong", selected ? selected.anchor.label : "Комментарии"),
        action(
          "",
          () => {
            panel = false;
            render();
          },
          "icon-button",
        ),
      );
      const close = header.querySelector("button");
      close?.setAttribute("aria-label", "Закрыть комментарии");
      close?.append(icon("close"));
      pane.append(header);
      const body = element("div", "", "body");
      body.dataset.discussion = currentKey();
      if (!session && linkedLoading && busy === "login") {
        const status = element("p", "Открываем обсуждение…", "muted");
        status.setAttribute("role", "status");
        body.append(status);
      } else if (!session) {
        const loginBlock = element("div", "", "login");
        loginBlock.append(
          element("strong", "Войдите в Notemora"),
          action(
            busy ? "Открываем вход…" : "Войти",
            () => void login(),
            "primary",
          ),
        );
        body.append(loginBlock);
      } else {
        const account = element("div", "", "controls account");
        const logoutButton = action("Выйти", () => void logout(), "link");
        logoutButton.prepend(icon("logout"));
        account.append(
          element("span", session.user.name, "muted"),
          logoutButton,
        );
        body.append(account);
        if (selected) {
          const back = action(
            "Все обсуждения",
            () => {
              selected = undefined;
              render();
            },
            "back link",
          );
          back.prepend(icon("back"));
          body.append(
            back,
            element("div", selected.context.pageTitle, "block-label"),
          );
          if (selected.context.sitePath)
            body.append(
              element(
                "p",
                selected.context.sitePath,
                "block-label thread-route",
              ),
            );
          const controls = element("div", "", "controls");
          const label = navigation
            ? "Открываем страницу…"
            : blockWait
              ? "Ищем блок…"
              : "Показать блок";
          const show = action(label, () => {
            if (!blockWait) showBlock();
          });
          if (blockWait) {
            show.setAttribute("aria-busy", "true");
            show.setAttribute("aria-disabled", "true");
          }
          show.dataset.focus = "show-block";
          show.prepend(icon("target"));
          controls.append(show);
          body.append(controls);
          const thread = selectedThread;
          if (!thread) body.append(element("p", "Новое обсуждение", "muted"));
          if (thread?.reviewClosed)
            body.append(element("p", "Проверка закрыта", "muted"));
          const comments = thread?.comments ?? [];
          const ids = new Set(comments.map((comment) => comment.id));
          if (selected.replyTo && !ids.has(selected.replyTo.id))
            selected.replyTo = undefined;
          const replies = new Map<string, ReviewComment[]>();
          for (const comment of comments) {
            if (comment.parentCommentId && ids.has(comment.parentCommentId)) {
              const group = replies.get(comment.parentCommentId) ?? [];
              group.push(comment);
              replies.set(comment.parentCommentId, group);
            }
          }
          for (const comment of comments) {
            if (comment.parentCommentId && ids.has(comment.parentCommentId))
              continue;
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
            for (const file of comment.attachments)
              article.append(image(file.id));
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
              const pressed =
                mark === "fixed" ? fixed : comment.status === "confirmed";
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
            if (!comment.parentCommentId && !thread?.reviewClosed) {
              actions.append(
                action(
                  "Ответить",
                  () => {
                    if (!selected || busy) return;
                    selected.replyTo = comment;
                    render();
                    shadow.querySelector("textarea")?.focus();
                  },
                  "link",
                ),
              );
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
                    confirmation = "";
                    render();
                  }),
                );
                footer.append(buttons);
              } else
                footer.append(
                  action(
                    "Удалить",
                    () => {
                      confirmation = comment.id;
                      render();
                    },
                    "link danger",
                  ),
                );
            }
            article.append(footer);
            return article;
          }
        } else {
          const input = element("input");
          input.type = "search";
          input.placeholder = "Поиск по замечаниям";
          input.setAttribute("aria-label", "Поиск комментариев");
          input.value = search;
          input.dataset.focus = "search";
          input.oninput = () => {
            search = input.value;
            render();
          };
          body.append(input);
          const controls = element("div", "", "controls");
          controls.append(
            action(allPages ? "Все страницы" : "Эта страница", () => {
              allPages = !allPages;
              render();
            }),
            action(loading ? "Загрузка…" : "Обновить", () => void load()),
          );
          body.append(controls);
          const query = search.trim().toLocaleLowerCase();
          const current = context();
          const list = visibleThreads.filter(
            (thread) =>
              (allPages || samePage(thread.context, current)) &&
              (!query ||
                [
                  thread.context.pageTitle,
                  thread.context.sitePath ?? "",
                  thread.anchor.label,
                  ...thread.comments.map((comment) => comment.body),
                ].some((value) => value.toLocaleLowerCase().includes(query))),
          );
          if (!list.length) {
            const pending = linkedLoading
              ? "Открываем обсуждение…"
              : loading
                ? "Загружаем комментарии…"
                : "Нет комментариев";
            const status = element("div", pending, "empty");
            if (linkedLoading || loading) status.setAttribute("role", "status");
            body.append(status);
          }
          for (const thread of list) {
            const row = action(
              "",
              () =>
                choose({
                  anchor: thread.anchor,
                  context: thread.context,
                  threadId: thread.id,
                }),
              "row",
            );
            row.append(
              element("strong", thread.context.pageTitle),
              element("span", thread.comments[0]?.body ?? ""),
              element(
                "span",
                `${thread.anchor.label} · ${thread.comments.length}`,
              ),
            );
            body.append(row);
          }
        }
      }
      if (error) {
        const notice = element("p", error, "error");
        notice.setAttribute("role", "alert");
        body.append(notice);
      }
      pane.append(body);
      if (session && selected && !selectedThread?.reviewClosed) {
        const form = element("form", "", "composer");
        const label = element(
          "label",
          selected.replyTo
            ? `Ответ на комментарий · ${selected.replyTo.author.name}`
            : selected.threadId
              ? "Ответить"
              : "Комментарий",
        );
        const input = element("textarea");
        input.maxLength = 4000;
        input.value = draft().body;
        input.dataset.focus = "composer";
        input.id = "review-composer";
        input.required = true;
        input.disabled = busy !== null;
        label.htmlFor = input.id;
        input.oninput = () => {
          const value = draft();
          if (value.body !== input.value) {
            value.body = input.value;
            value.requestId = crypto.randomUUID();
            value.prepared = undefined;
          }
          beginCapture(value, selected!.anchor);
        };
        const button = element(
          "button",
          busy === "send" ? "Отправка…" : "Отправить",
          "primary",
        );
        button.type = "submit";
        form.onsubmit = (event) => {
          event.preventDefault();
          if (!busy) void send();
        };
        const buttons = element("div", "", "composer-actions");
        form.append(label);
        if (selected.replyTo) {
          form.append(element("p", selected.replyTo.body, "reply-quote"));
          buttons.append(
            action(
              "Отменить ответ",
              () => {
                if (!selected) return;
                selected.replyTo = undefined;
                render();
                shadow.querySelector("textarea")?.focus();
              },
              "link",
            ),
          );
        }
        form.append(input);
        if (options.screenshots !== false)
          form.append(
            element("span", "Снимок страницы будет прикреплён.", "muted"),
          );
        buttons.append(button);
        form.append(buttons);
        pane.append(form);
      }
      if (busy) {
        for (const button of pane.querySelectorAll("button")) {
          if (busy === "mark" && button.classList.contains("comment-mark"))
            button.setAttribute("aria-disabled", "true");
          else button.disabled = true;
        }
      }
      ui.append(pane);
      if (body.dataset.discussion === previousDiscussion)
        body.scrollTop = scrollTop;
    }
    if (focusName) {
      const next = shadow.querySelector(
        `[data-focus="${CSS.escape(focusName)}"]`,
      );
      if (
        next instanceof HTMLButtonElement &&
        (next.classList.contains("comment-mark") ||
          focusName === "show-block") &&
        !next.disabled
      ) {
        next.focus({ preventScroll: true });
      } else if (
        (next instanceof HTMLInputElement ||
          next instanceof HTMLTextAreaElement) &&
        !next.disabled
      ) {
        next.focus({ preventScroll: true });
        if (selectionStart !== null)
          next.setSelectionRange(selectionStart, selectionStart);
      }
    }
    positionToolbar();
    queueGeometry();
  }
  function inside(event: Event) {
    return event.composedPath().includes(host);
  }
  function chooseTarget(node: Element, point?: { x: number; y: number }) {
    if (!visibleRect(node)) return;
    const rect = node.getBoundingClientRect();
    const atPointer =
      point &&
      point.x >= rect.left &&
      point.x <= rect.right &&
      point.y >= rect.top &&
      point.y <= rect.bottom;
    const anchor = anchorFor(
      node,
      atPointer ? point.x : rect.left + rect.width / 2,
      atPointer ? point.y : rect.top + rect.height / 2,
    );
    if (!anchor) {
      picking = false;
      panel = true;
      error = "Не удалось привязать комментарий к этому элементу";
      render();
      return;
    }
    const page = context();
    const existing = live().find(
      (thread) =>
        samePage(thread.context, page) && thread.anchor.key === anchor.key,
    );
    choose({ anchor, context: page, threadId: existing?.id });
  }
  function captureEvent(event: Event) {
    if (!enabled || inside(event)) return;
    if ((reveal || blockWait !== undefined) && event.type === "pointerdown") {
      cancelReveal();
      render();
    }
    if (event.type === "click" && performance.now() < swallowClickUntil) {
      event.preventDefault();
      event.stopImmediatePropagation();
      swallowClickUntil = 0;
      return;
    }
    if (!picking || busy) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type === "pointercancel" || event.type === "touchcancel")
      return clearPointer();
    if (event instanceof MouseEvent && event.button !== 0) return;
    if (event.type === "pointerdown" && event instanceof MouseEvent)
      movePicker(event.clientX, event.clientY);
    let point: { clientX: number; clientY: number } | undefined;
    if (
      event instanceof MouseEvent &&
      (event.type === "pointerup" || event.type === "click")
    )
      point = event;
    if (
      typeof TouchEvent !== "undefined" &&
      event instanceof TouchEvent &&
      event.type === "touchend"
    )
      point = event.changedTouches[0];
    if (!point) return;
    const keyboardClick =
      event.type === "click" &&
      event instanceof MouseEvent &&
      event.detail === 0;
    if (!keyboardClick) movePicker(point.clientX, point.clientY);
    const target =
      pickTarget() ??
      (keyboardClick && event.target instanceof Element ? event.target : null);
    if (!target) return;
    if (event.type !== "click") swallowClickUntil = performance.now() + 700;
    chooseTarget(target, keyboardClick ? undefined : pointerPoint);
  }
  function keyboard(event: KeyboardEvent) {
    if (!enabled || event.defaultPrevented) return;
    const editing = event
      .composedPath()
      .some(
        (node) =>
          node instanceof HTMLInputElement ||
          node instanceof HTMLTextAreaElement ||
          node instanceof HTMLSelectElement ||
          (node instanceof HTMLElement && node.isContentEditable),
      );
    if (event.key === "Escape" && active && (panel || picking || reveal)) {
      event.stopImmediatePropagation();
      if (reveal) return finishReveal();
      if (picking) {
        picking = false;
        panel = true;
      } else panel = false;
      render();
      return;
    }
    if (picking && !busy && !event.ctrlKey && !event.metaKey && !event.altKey) {
      if (
        ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        stepPicker(event.key);
        return;
      }
      if (event.key === "Enter" && !inside(event)) {
        const target = pickTarget();
        if (!target) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        chooseTarget(target, pointerPoint);
        return;
      }
    }
    if (
      !editing &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      (event.code === "KeyC" || event.key.toLowerCase() === "c")
    ) {
      event.preventDefault();
      event.stopImmediatePropagation();
      active = true;
      if (session && !busy) {
        picking = !picking;
        panel = !picking;
        if (
          picking &&
          document.activeElement instanceof Element &&
          document.activeElement !== document.body &&
          document.activeElement !== document.documentElement &&
          !document.activeElement.closest("[data-review-widget]")
        )
          focusedTarget = document.activeElement;
      } else panel = true;
      render();
    }
  }
  const events = [
    "pointerdown",
    "pointerup",
    "mousedown",
    "mouseup",
    "touchstart",
    "touchend",
    "pointercancel",
    "touchcancel",
    "click",
  ];
  for (const name of events)
    document.addEventListener(name, captureEvent, {
      capture: true,
      passive: false,
    });
  // Shadow DOM не должен отдавать Tab/Escape обработчикам модального окна хоста.
  const isolateKeyboard = (event: KeyboardEvent) => {
    if (!enabled || !inside(event)) return;
    keyboard(event);
    event.stopImmediatePropagation();
  };
  document.addEventListener("keydown", isolateKeyboard, true);
  document.addEventListener("keydown", keyboard, true);
  document.addEventListener("pointermove", pointerMove, {
    capture: true,
    passive: true,
  });
  document.addEventListener("pointerout", pointerOut, true);
  document.addEventListener("focusin", focusTarget, true);
  window.addEventListener("blur", clearPointer);
  window.addEventListener("scroll", queueGeometry, true);
  window.addEventListener("resize", queueGeometry);
  const observer = new MutationObserver(queueGeometry);
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["class", "style", "hidden", "inert", "aria-hidden"],
  });
  const refresh = () => {
    if (enabled && !document.hidden && active && !busy) void load();
  };
  const timer = setInterval(refresh, 30000);
  window.addEventListener("focus", refresh);
  render();
  if (options.surface === "site") {
    queueMicrotask(() => void login());
  } else if (window.top === window) {
    queueMicrotask(() => {
      if (signal.aborted) return;
      const result = resumeRedirectSignIn(
        service.origin,
        options.projectId,
        signal,
      );
      if (!result) return;
      pageKey = pageIdentity(context());
      active = true;
      panel = true;
      void completeLogin(result);
    });
  }
  return {
    open() {
      if (!enabled || destroyed) return;
      active = true;
      panel = true;
      render();
    },
    signIn: login,
    toggle() {
      if (!enabled || destroyed || busy) return;
      active = !active;
      panel = active;
      picking = false;
      render();
    },
    pick() {
      if (!enabled || destroyed || busy) return;
      active = true;
      picking = session ? !picking : false;
      panel = !picking;
      render();
    },
    setEnabled(next) {
      if (destroyed || enabled === next) return;
      enabled = next;
      if (!enabled) {
        active = false;
        panel = false;
        picking = false;
        swallowClickUntil = 0;
      }
      render();
    },
    refreshContext() {
      if (destroyed) return;
      const nextPage = pageIdentity(context());
      if (pageKey !== nextPage) {
        const resume = navigation === nextPage && panel && selected;
        if (!resume && (!selected || !samePage(selected.context, context())))
          selected = undefined;
        picking = false;
        clearPointer();
        cancelReveal();
        pageKey = nextPage;
        if (resume) {
          showBlock(true);
          return;
        }
      }
      pageKey = nextPage;
      render();
    },
    destroy() {
      destroyed = true;
      controller.abort();
      ++revision;
      clearInterval(timer);
      cancelReveal();
      if (frame) cancelAnimationFrame(frame);
      if (highlightFrame) cancelAnimationFrame(highlightFrame);
      observer.disconnect();
      document.removeEventListener("keydown", isolateKeyboard, true);
      document.removeEventListener("keydown", keyboard, true);
      document.removeEventListener("pointermove", pointerMove, true);
      document.removeEventListener("pointerout", pointerOut, true);
      document.removeEventListener("focusin", focusTarget, true);
      window.removeEventListener("blur", clearPointer);
      for (const name of events)
        document.removeEventListener(name, captureEvent, true);
      window.removeEventListener("scroll", queueGeometry, true);
      window.removeEventListener("resize", queueGeometry);
      window.removeEventListener("focus", refresh);
      clearImages();
      drafts.clear();
      highlighter.destroy();
      host.remove();
    },
  };
}
