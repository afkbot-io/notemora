import { z } from "zod";

const responseSchema = z.object({
  accessToken: z.string(),
  expiresAt: z.string(),
  user: z.object({ id: z.string(), name: z.string() }),
});
export type WidgetSession = z.infer<typeof responseSchema>;

/** Для опубликованного сайта разрешение уже получено при открытии ссылки. */
export async function publishedSiteSession(
  signal: AbortSignal,
  path = "/__notemora/widget",
): Promise<WidgetSession> {
  const endpoint = new URL(path, location.href);
  if (
    endpoint.origin !== location.origin ||
    !endpoint.pathname.startsWith("/__notemora/")
  )
    throw new Error("Адрес сессии опубликованного сайта недействителен.");
  const response = await fetch(endpoint, {
    method: "POST",
    credentials: "include",
    cache: "no-store",
    redirect: "error",
    signal,
  });
  if (!response.ok)
    throw new Error("Доступ к сайту завершён. Откройте ссылку заново.");
  return responseSchema.parse(await response.json());
}

const redirectSchema = z.object({
  verifier: z.string(),
  state: z.string(),
  expiresAt: z.number(),
});
const loginTimeout = 180_000;

function encoded(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

/** Генерирует PKCE S256. Секрет verifier не передаётся через URL или postMessage. */
export async function createProof() {
  const verifier = encoded(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = encoded(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
    ),
  );
  return {
    verifier,
    challenge,
    state: encoded(crypto.getRandomValues(new Uint8Array(24))),
  };
}

function authorizeUrl(
  serviceUrl: string,
  projectId: string,
  proof: Awaited<ReturnType<typeof createProof>>,
): URL {
  const url = new URL("/authorize", serviceUrl);
  url.search = new URLSearchParams({
    project: projectId,
    origin: location.origin,
    challenge: proof.challenge,
    state: proof.state,
  }).toString();
  return url;
}

function redirectKey(serviceUrl: string, projectId: string): string {
  return `notemora:authorization:${serviceUrl}:${projectId}`;
}

/** Начинает вход в текущей вкладке. PKCE verifier остаётся в этой вкладке. */
export async function startRedirectSignIn(
  serviceUrl: string,
  projectId: string,
  signal: AbortSignal,
): Promise<void> {
  const returnTo = new URL(location.href);
  if (returnTo.username || returnTo.password)
    throw new Error("Откройте страницу без учётных данных в адресе");
  const proof = await createProof();
  signal.throwIfAborted();
  const url = authorizeUrl(serviceUrl, projectId, proof);
  url.hash = new URLSearchParams({ returnTo: returnTo.href }).toString();
  try {
    sessionStorage.setItem(
      redirectKey(serviceUrl, projectId),
      JSON.stringify({
        verifier: proof.verifier,
        state: proof.state,
        expiresAt: Date.now() + loginTimeout,
      }),
    );
  } catch {
    throw new Error("Для входа разрешите хранилище данных для этой вкладки");
  }
  const link = document.createElement("a");
  link.href = url.href;
  link.target = "_self";
  link.referrerPolicy = "no-referrer";
  link.click();
}

/** Считывает результат возврата, сохраняя исходные параметры и хеш страницы. */
export function resumeRedirectSignIn(
  serviceUrl: string,
  projectId: string,
  signal: AbortSignal,
): Promise<WidgetSession> | undefined {
  const url = new URL(location.href);
  const callback = /[?&]__notemora_auth=([\w-]{32})\.([\w-]{1,128})$/.exec(
    url.search,
  );
  const [, state, code] = callback ?? [];
  if (!callback || !state || !code) return;
  url.search = url.search.slice(0, callback.index);
  return finishRedirect(state, code);

  async function finishRedirect(state: string, code: string) {
    history.replaceState(history.state, "", url.href);
    const key = redirectKey(serviceUrl, projectId);
    const stored = sessionStorage.getItem(key);
    const pending = redirectSchema.safeParse(JSON.parse(stored ?? "null"));
    if (!pending.success || pending.data.state !== state)
      throw new Error("Не удалось подтвердить вход. Войдите ещё раз.");
    sessionStorage.removeItem(key);
    if (pending.data.expiresAt <= Date.now())
      throw new Error("Время входа истекло. Повторите.");
    return exchange(serviceUrl, projectId, code, pending.data.verifier, signal);
  }
}

/** Открывается непосредственно из клика; проверяет origin, WindowProxy и state, освобождает таймеры. */
export async function signIn(
  serviceUrl: string,
  projectId: string,
  signal: AbortSignal,
): Promise<WidgetSession> {
  const popup = window.open(
    "about:blank",
    "review-" + crypto.randomUUID(),
    "popup,width=500,height=680",
  );
  if (!popup)
    throw new Error("Разрешите всплывающее окно для входа в Notemora");
  let proof: Awaited<ReturnType<typeof createProof>>;
  try {
    proof = await createProof();
  } catch (error) {
    popup.close();
    throw error;
  }
  if (signal.aborted) {
    popup.close();
    signal.throwIfAborted();
  }
  const origin = new URL(serviceUrl).origin;
  const url = authorizeUrl(serviceUrl, projectId, proof);
  const code = await new Promise<string>((resolve, reject) => {
    const cleanup = () => {
      clearInterval(closed);
      clearTimeout(timeout);
      window.removeEventListener("message", receive);
      signal.removeEventListener("abort", abort);
      popup.close();
    };
    const abort = () => {
      cleanup();
      reject(new Error("Вход отменён"));
    };
    const receive = (event: MessageEvent<unknown>) => {
      if (event.origin !== origin || event.source !== popup) return;
      const data = z
        .object({
          type: z.literal("review:authorization"),
          state: z.string(),
          code: z.string(),
        })
        .safeParse(event.data);
      if (!data.success || data.data.state !== proof.state) return;
      cleanup();
      resolve(data.data.code);
    };
    const closed = setInterval(() => {
      if (popup.closed) {
        cleanup();
        reject(new Error("Окно входа закрыто"));
      }
    }, 500);
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error("Время входа истекло. Повторите."));
    }, loginTimeout);
    window.addEventListener("message", receive);
    signal.addEventListener("abort", abort, { once: true });
    popup.location.replace(url.toString());
  });
  return exchange(serviceUrl, projectId, code, proof.verifier, signal);
}

async function exchange(
  serviceUrl: string,
  projectId: string,
  code: string,
  verifier: string,
  signal: AbortSignal,
): Promise<WidgetSession> {
  const response = await fetch(new URL("/api/auth/exchange", serviceUrl), {
    method: "POST",
    credentials: "omit",
    redirect: "error",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      code,
      verifier,
      projectId,
      origin: location.origin,
    }),
  });
  if (!response.ok) throw new Error("Не удалось завершить вход. Повторите.");
  return responseSchema.parse(await response.json());
}
