import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";

export const origin = "http://127.0.0.1:5999";
export const service = "https://review.example.test";

/** Возвращает статические файлы кабинета, сохраняя проверку Referer при входе. */
async function cabinetAsset(route, url) {
  if (
    [
      "/manifest.webmanifest",
      "/sw.js",
      "/apple-touch-icon.png",
      "/favicon.ico",
      "/favicon.svg",
    ].includes(url.pathname)
  )
    return {
      path: fileURLToPath(
        new URL("../../apps/web/dist" + url.pathname, import.meta.url),
      ),
    };
  if (url.pathname === "/authorize") {
    expect(await route.request().headerValue("referer")).toBeNull();
  }
  if (
    url.pathname === "/authorize" ||
    url.pathname === "/" ||
    url.pathname.startsWith("/assets/")
  ) {
    const file = url.pathname.startsWith("/assets/")
      ? url.pathname.slice(1)
      : "index.html";
    return {
      path: fileURLToPath(
        new URL(`../../apps/web/dist/${file}`, import.meta.url),
      ),
    };
  }
}

/** Проверяет авторизацию перед чтением или изменением обсуждения. */
function handleDiscussion(
  route,
  { dashboard, account, headers, existing, thread },
) {
  const request = route.request();
  const url = new URL(request.url());
  if (dashboard) {
    expect(request.headers()["x-csrf-token"]).toBe(account.csrfToken);
  } else {
    expect(request.headers().authorization).toBe(
      "Bearer synthetic-widget-token",
    );
    expect(request.headers().cookie).toBeUndefined();
  }
  if (request.method() === "GET" && url.pathname.endsWith("/threads")) {
    return route.fulfill({
      headers,
      json: { threads: existing ? [thread] : [], nextCursor: null },
    });
  }
  const status = /\/comments\/([^/]+)\/status$/.exec(url.pathname);
  if (request.method() === "PUT" && status) {
    const comment = thread.comments.find(({ id }) => id === status[1]);
    const { mark, checked } = request.postDataJSON();
    comment.status = checked ? mark : mark === "fixed" ? "open" : "fixed";
    return route.fulfill({ headers, json: thread });
  }
  if (
    request.method() === "POST" &&
    url.pathname.endsWith(`/threads/${thread.id}/comments`)
  ) {
    const { body, parentCommentId } = request.postDataJSON();
    expect(request.postDataJSON().attachmentIds).toEqual([]);
    expect(request.postDataJSON().captureState).toBe("none");
    expect(parentCommentId).toBe(thread.comments[0].id);
    thread.comments.push({
      ...thread.comments[0],
      id: "comment-answer",
      body,
      parentCommentId,
      captureState: "captured",
      attachments: [
        {
          id: "legacy-reply",
          width: 10,
          height: 10,
          size: 10,
          contentType: "image/webp",
          context: {},
        },
      ],
      status: "open",
    });
    return route.fulfill({ status: 201, headers, json: thread });
  }
  throw new Error(
    `Unexpected fixture request: ${request.method()} ${url.pathname}`,
  );
}

async function mockService(
  context,
  {
    existing = false,
    cabinet = false,
    dashboard = false,
    twoComments = false,
    guest = false,
    keycloakEnabled = false,
    surface = "app",
    pageKey = "checkout-fixture",
  },
) {
  const headers = {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Headers": "authorization,content-type",
    "Access-Control-Allow-Methods": "GET,POST,PUT,OPTIONS",
  };
  const thread = {
    id: "thread-delivery",
    context: {
      surface,
      pageKey,
      pageTitle: "Оформление заказа",
      build: "fixture",
      viewport: { width: 1280, height: 900 },
      locale: "ru",
    },
    anchor: {
      key: "id:delivery",
      selector: '[data-review-id="delivery"]',
      label: "Способ получения",
      x: 0.5,
      y: 0.5,
    },
    comments: [
      {
        id: "comment-delivery",
        body: "Проверить отступы в блоке доставки",
        author: { id: "designer", name: "Дизайнер" },
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 7 * 86400_000).toISOString(),
        canDelete: true,
        ...(guest ? { canSetStatus: false, status: "confirmed" } : {}),
        captureState: "none",
        attachments: [],
      },
    ],
  };
  if (twoComments)
    thread.comments.push({
      ...thread.comments[0],
      id: "comment-followup",
      body: "Проверить подпись кнопки",
    });
  const account = {
    csrfToken: "synthetic-csrf",
    user: {
      id: "designer",
      name: "Дизайнер",
      email: "designer@example.test",
      active: true,
      owner: false,
      state: "active",
    },
  };
  let challenge;
  function cabinetResponse(route, url) {
    if (url.pathname === "/api/auth/me")
      return dashboard ? { json: account } : { status: 401 };
    if (url.pathname === "/api/auth/login") return { json: account };
    if (url.pathname === "/api/projects")
      return {
        json: dashboard
          ? [
              {
                id: "synthetic-ui",
                name: "Доставка",
                role: guest ? "guest" : "member",
                origins: [origin],
              },
            ]
          : [],
      };
    if (dashboard && url.pathname === "/api/projects/synthetic-ui/members")
      return { json: [{ ...account.user, role: "member" }] };
    if (dashboard && url.pathname === "/api/v1/projects/synthetic-ui/sites")
      return { json: [] };
    if (url.pathname === "/api/auth/authorize") {
      expect(route.request().postDataJSON()).toMatchObject({
        projectId: "synthetic-ui",
        origin,
        challenge,
      });
      return { json: { code: "synthetic-code" } };
    }
  }
  await context.route(`${service}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "OPTIONS")
      return route.fulfill({ status: 204, headers });
    if (url.pathname === "/authorize") {
      challenge = url.searchParams.get("challenge");
      expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    }
    if (cabinet || dashboard) {
      const asset = await cabinetAsset(route, url);
      if (asset) return route.fulfill(asset);
      const response = cabinetResponse(route, url);
      if (response) return route.fulfill(response);
    }
    if (url.pathname === "/authorize") {
      return route.fulfill({
        contentType: "text/html",
        body: `<script>
          const state = ${JSON.stringify(url.searchParams.get("state"))};
          const returnTo = new URLSearchParams(location.hash.slice(1)).get('returnTo');
          if (returnTo) {
            const url = new URL(returnTo);
            url.searchParams.append('__notemora_auth', state + '.synthetic-code');
            location.replace(url.href);
          } else {
            opener.postMessage({type:'review:authorization',state,code:'synthetic-code'},${JSON.stringify(origin)});
          }
        </script>`,
      });
    }
    if (url.pathname === "/api/auth/keycloak") {
      return route.fulfill({ json: { enabled: keycloakEnabled } });
    }
    if (url.pathname === "/api/auth/exchange") {
      const body = request.postDataJSON();
      expect(body).toMatchObject({
        code: "synthetic-code",
        projectId: "synthetic-ui",
        origin,
      });
      expect(
        createHash("sha256").update(body.verifier).digest("base64url"),
      ).toBe(challenge);
      expect(await request.headerValue("cookie")).toBeNull();
      return route.fulfill({
        headers,
        json: {
          accessToken: "synthetic-widget-token",
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          user: { id: "designer", name: "Дизайнер" },
        },
      });
    }
    return handleDiscussion(route, {
      dashboard,
      account,
      headers,
      existing,
      thread,
    });
  });
}

export async function openCabinet(page, context, { guest = false } = {}) {
  await mockService(context, {
    dashboard: true,
    existing: true,
    twoComments: true,
    guest,
  });
  await page.goto(service);
  return page.getByRole("region", { name: "Переписка" });
}

/** Подключает настоящий собранный SDK к странице и синтетическому API без внешней сети. */
export async function openWidget(
  page,
  context,
  {
    existing = false,
    belowFold = false,
    screenshots = false,
    signIn = true,
    cabinet = false,
    keycloakEnabled = false,
    embedded = false,
    pageUrl = origin,
    surface = "app",
    pageKey = "checkout-fixture",
    twoComments = false,
    guest = false,
  } = {},
) {
  await mockService(context, {
    existing,
    cabinet,
    twoComments,
    guest,
    keycloakEnabled,
    surface,
    pageKey,
  });
  await context.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/frame-host") {
      return route.fulfill({
        contentType: "text/html",
        body: '<iframe src="/" style="width:100%;height:800px"></iframe>',
      });
    }
    if (url.pathname.startsWith("/sdk/")) {
      return route.fulfill({
        contentType: "text/javascript",
        body: await readFile(
          new URL(
            `../../packages/sdk/dist/${basename(url.pathname)}`,
            import.meta.url,
          ),
        ),
      });
    }
    return route.fulfill({
      contentType: "text/html",
      headers: cabinet
        ? {
            "Cross-Origin-Opener-Policy": "same-origin",
            "Referrer-Policy": "unsafe-url",
          }
        : {},
      body: `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SDK fixture</title>
      <style>body{margin:0;background:#f5f7fb;font:16px/1.5 system-ui;color:#182438;min-height:2200px}main{margin:96px 24px;width:min(340px,calc(100vw - 48px))}article{padding:24px;background:white;border:1px solid #dce3ef;border-radius:14px;margin:24px 0}h1{font-size:24px}button{padding:12px;border:1px solid #bcc9de;border-radius:10px;background:white;font:inherit;cursor:pointer}#delivery{margin-top:${belowFold ? 1400 : 24}px}#confirm{margin-top:48px}input{display:block;padding:12px;margin-top:32px;width:100%;box-sizing:border-box}</style>
      <main><h1>Оформление заказа</h1><article id="delivery" data-review-id="delivery" data-review-label="Способ получения"><h2>Доставка</h2><button id="nested">Изменить адрес</button></article><button id="confirm" data-review-id="confirm" data-review-label="Подтвердить заказ">Подтвердить заказ</button><input aria-label="Поле страницы"></main>
      <script type="module">import{initReview}from'/sdk/review.js';window.pageKey=${JSON.stringify(pageKey)};window.review=initReview({serviceUrl:${JSON.stringify(service)},projectId:'synthetic-ui',surface:${JSON.stringify(surface)},build:'fixture',screenshots:${JSON.stringify(screenshots)},page:()=>({key:window.pageKey,title:'Оформление заказа'})});document.querySelector('#confirm').addEventListener('click',()=>{document.body.dataset.activated='true'});</script></html>`,
    });
  });
  await page.goto(embedded ? `${origin}/frame-host` : pageUrl);
  const scope = embedded ? page.frameLocator("iframe") : page;
  const widget = scope.locator("[data-review-widget]");
  await widget
    .getByRole("button", { name: "Комментарии", exact: true })
    .click();
  const panel = widget.getByRole("dialog", {
    name: "Комментарии к интерфейсу",
  });
  if (signIn) {
    await panel.getByRole("button", { name: "Войти", exact: true }).click();
    await expect(
      panel.getByRole("button", { name: "Выйти", exact: true }),
    ).toBeVisible();
  }
  return {
    widget,
    panel,
    target: scope.locator("#delivery"),
    confirm: scope.locator("#confirm"),
  };
}

/** Сравнивает видимую рамку с границами реального блока, а не с координатой фикстуры. */
export async function expectAligned(overlay, target) {
  await expect(overlay).toBeVisible();
  await expect
    .poll(async () => {
      const bounds = await overlay.boundingBox();
      const block = await target.boundingBox();
      if (!bounds || !block) return false;
      return ["x", "y", "width", "height"].every(
        (key) => Math.abs(bounds[key] - block[key]) < 1,
      );
    })
    .toBe(true);
}
