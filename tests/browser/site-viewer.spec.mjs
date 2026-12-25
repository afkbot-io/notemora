import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { expectAligned } from "./widget-fixture.mjs";

const origin = "https://review.example.test";
const siteId = "11111111-2222-4333-8444-555555555555";
const pagePath = `/sites/${siteId}/guide?mode=demo#intro`;
const frameUrl = `${origin}/guide?mode=demo&__notemora_view=fixture#intro`;
const siteCors = { "access-control-allow-origin": "null" };

/** Проверяет открытие версии по тому же маршруту и с тем же CSRF, что и кабинет. */
async function openSandbox(route, { denied, routed, withVersions }) {
  expect(route.request().method()).toBe("POST");
  expect(await route.request().headerValue("x-csrf-token")).toBe(
    "fixture-csrf",
  );
  const { target, version = 2 } = route.request().postDataJSON();
  expect(route.request().postDataJSON()).toMatchObject({ siteId });
  if (!routed) expect(target).toBe("/guide?mode=demo#intro");
  const view = new URL(target, origin);
  // Каждому открытию sandbox API выдаёт отдельную сессию, даже для прежнего пути.
  view.searchParams.set("__notemora_view", randomUUID());
  if (withVersions) view.searchParams.set("fixtureVersion", version);
  return route.fulfill(
    denied
      ? { status: 404, json: { detail: "Проект недоступен" } }
      : {
          json: {
            name: "Сайт проекта",
            url: routed ? view.href : frameUrl,
            ...(withVersions && {
              version,
              latestVersion: 2,
              projectId: "demo",
              versions: [
                { version: 2, publishedAt: "2026-12-11T13:00:00Z" },
                { version: 1, publishedAt: "2026-12-10T13:00:00Z" },
              ],
            }),
          },
        },
  );
}

async function mockSite(
  context,
  denied = false,
  routed = false,
  initialThread = undefined,
  withVersions = false,
) {
  let savedThread = initialThread;
  function discussionRequest(route, path) {
    if (route.request().method() === "OPTIONS")
      return route.fulfill({
        status: 204,
        headers: {
          ...siteCors,
          "access-control-allow-methods": "GET, POST",
          "access-control-allow-headers": "authorization, content-type",
        },
      });
    if (path.includes("/threads/") && path.endsWith("/" + savedThread?.id))
      return route.fulfill({ headers: siteCors, json: savedThread });
    if (path.endsWith("/attachments"))
      return route.fulfill({
        status: 201,
        headers: siteCors,
        json: {
          id: "fixture-attachment",
          width: 300,
          height: 100,
          size: 200,
          contentType: "image/webp",
          context: {},
        },
      });
    if (route.request().method() === "POST") {
      const { anchor, body, context } = route.request().postDataJSON();
      savedThread = {
        id: "aaaaaaaa-2222-4333-8444-555555555555",
        anchor,
        context,
        comments: [
          {
            id: "fixture-comment",
            body,
            author: { id: "fixture", name: "Участник" },
            createdAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 86400000).toISOString(),
            canDelete: true,
            captureState: "none",
            attachments: [],
          },
        ],
      };
      return route.fulfill({
        status: 201,
        headers: siteCors,
        json: savedThread,
      });
    }
    return route.fulfill({
      headers: siteCors,
      json: { threads: savedThread ? [savedThread] : [], nextCursor: null },
    });
  }
  await context.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/api/auth/me")
      return route.fulfill({
        json: {
          csrfToken: "fixture-csrf",
          user: {
            id: "fixture",
            name: "Участник",
            email: "member@example.test",
            active: true,
            owner: false,
            state: "active",
          },
        },
      });
    if (path === "/api/site-access/sandbox") {
      return openSandbox(route, { denied, routed, withVersions });
    }
    if (path === "/capture.html")
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: `<!doctype html><meta charset="utf-8"><style>
          body { margin: 0; padding: 45px; font: 16px system-ui; }
          main { display: flex; gap: 12px; align-items: center; }
          input { width: 140px; }
          strong { display: block; width: 200px; padding: 8px; background: #d23ab1; }
        </style>
        <main><input value="Закрытое поле"><strong data-review-id="capture-target">Нужный заголовок</strong></main>
        <script type="module">
          import {initReview} from "/__notemora/sdk/review.js";
          initReview({serviceUrl:"${origin}",projectId:"fixture-project",surface:"site",
            siteSessionPath:"/__notemora/widget"});
        </script>`,
      });
    if (path === "/overview.html")
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: `<!doctype html><meta charset="utf-8"><h1>Обзор</h1>
          <script type="module">
            import {initReview} from "/__notemora/sdk/review.js";
            initReview({serviceUrl:"${origin}",projectId:"fixture-project",surface:"site",
              siteSessionPath:"/__notemora/widget",screenshots:false});
          </script>`,
      });
    if (path === "/guide")
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: `<!doctype html><meta charset="utf-8"><h1>${withVersions ? "Сборка " + url.searchParams.get("fixtureVersion") : "Руководство"}</h1>
        <a href="#intro">Введение</a><a href="#summary">Итоги</a>
        <article data-review-id="test-card" data-review-label="Карточка анализа"
          data-page="intro"
          style="width:450px;padding:24px;border:1px solid">
          <h2>Анализ крови</h2><p>Результат за <strong>1 день</strong></p>
          <ul><li><strong>Подготовка.</strong> Прийти натощак.</li>
          <li>Записаться на приём.</li></ul>
        </article><script>
          function notify() {
            const route = new URL(location.href);
            route.searchParams.delete("__notemora_view");
            route.searchParams.delete("__notemora_thread");
            route.searchParams.delete("fixtureVersion");
            if (${routed}) document.querySelector("article").hidden = route.hash !== "#intro";
            parent.postMessage({type:"notemora:site-route",path:route.pathname+route.search+route.hash},"${origin}");
            dispatchEvent(new Event("notemora:route"));
          }
          addEventListener("hashchange", notify);
          notify();
        </script>
        <script type="module">
          import {initReview} from "/__notemora/sdk/review.js";
          const widget = initReview({serviceUrl:"${origin}",projectId:"fixture-project",surface:"site",
            siteSessionPath:"/__notemora/widget",screenshots:${routed}});
          addEventListener("notemora:route", () => widget.refreshContext());
        </script>`,
      });
    if (path.startsWith("/__notemora/sdk/") && path.endsWith(".js"))
      return route.fulfill({
        headers: siteCors,
        contentType: "text/javascript",
        path: fileURLToPath(
          new URL(
            `../../packages/sdk/dist/${path.split("/").pop()}`,
            import.meta.url,
          ),
        ),
      });
    if (path === "/__notemora/widget")
      return route.fulfill({
        headers: { ...siteCors, "access-control-allow-credentials": "true" },
        json: {
          accessToken: "fixture-widget",
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
          user: { id: "fixture", name: "Участник" },
        },
      });
    if (
      path.endsWith("/threads") ||
      path.endsWith("/attachments") ||
      path.includes("/threads/")
    ) {
      return discussionRequest(route, path);
    }
    const asset = path.startsWith("/assets/") ? path.slice(1) : "index.html";
    return route.fulfill({
      path: fileURLToPath(
        new URL(`../../apps/web/dist/${asset}`, import.meta.url),
      ),
    });
  });
}

test("сайт открывается сразу по ссылке с маршрутом", async ({
  page,
  context,
}) => {
  await mockSite(context);
  await page.goto(origin + pagePath);
  const frame = page.getByTitle("Сайт проекта");
  await expect(frame).toHaveAttribute("sandbox", /allow-scripts/);
  await expect(frame).not.toHaveAttribute("sandbox", /allow-same-origin/);
  await expect(
    page.frameLocator("iframe").getByRole("heading", { name: "Руководство" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Открыть сайт" })).toHaveCount(
    0,
  );
  await expect(page).toHaveURL(origin + pagePath);
});

test("комментарий сохраняет маршрут и открывает блок после смены GET и раздела", async ({
  page,
  context,
}) => {
  await context.addInitScript(() => {
    const encode = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (...args) {
      const pixels = this.getContext("2d").getImageData(
        0,
        0,
        this.width,
        this.height,
      ).data;
      let blue = 0;
      for (let i = 0; i < pixels.length; i += 4)
        if (pixels[i] === 49 && pixels[i + 1] === 91 && pixels[i + 2] === 223)
          blue++;
      document.documentElement.dataset.fixtureCapture = JSON.stringify({
        width: this.width,
        height: this.height,
        blue,
      });
      return encode.apply(this, args);
    };
  });
  await mockSite(context, false, true);
  await page.goto(origin + pagePath);
  const frame = page.frameLocator("iframe");
  const widget = frame.locator("[data-review-widget]");
  const heading = frame.getByRole("heading", { name: "Анализ крови" });
  const body = "Уточнить заголовок во введении";
  await widget.getByRole("button", { name: /^Комментарии/ }).click();
  await widget.getByRole("button", { name: /Выбрать блок/ }).click();
  await heading.click();
  await widget.getByRole("textbox", { name: "Комментарий" }).fill(body);
  const submitted = page.waitForRequest(
    (request) =>
      request.method() === "POST" && request.url().endsWith("/threads"),
  );
  await widget.getByRole("button", { name: "Отправить" }).click();
  const payload = (await submitted).postDataJSON();
  expect(payload.context.sitePath).toBe("/guide?mode=demo#intro");
  expect(payload.captureState).toBe("captured");
  const image = JSON.parse(
    await frame.locator("html").getAttribute("data-fixture-capture"),
  );
  expect(image.width).toBeLessThan(800);
  expect(image.height).toBeLessThan(240);
  expect(image.blue).toBeGreaterThan(100);
  await expect(widget.getByText(body, { exact: true })).toBeVisible();
  await page.goto(origin + `/sites/${siteId}/guide?mode=other#summary`);
  await widget.getByRole("button", { name: /^Комментарии/ }).click();
  await widget.getByRole("button", { name: "Эта страница" }).click();
  await widget.getByRole("button").filter({ hasText: body }).click();
  await widget.getByRole("button", { name: "Показать блок" }).click();
  await expect(page).toHaveURL(origin + pagePath);
  await expectAligned(
    widget.locator('[data-review-highlight="reveal"]'),
    heading,
  );
});

test("старый комментарий открывает скрытый раздел по его ссылке в меню", async ({
  page,
  context,
}) => {
  await mockSite(context, false, true, {
    id: "aaaaaaaa-2222-4333-8444-555555555555",
    context: {
      surface: "site",
      pageKey: "/guide",
      pageTitle: "Введение",
      url: origin + "/guide",
      build: "v1",
      locale: "ru",
      viewport: { width: 1280, height: 900 },
    },
    anchor: {
      key: '[data-review-id="test-card"] > h2',
      selector: '[data-review-id="test-card"] > h2',
      label: "<h2>",
      x: 0.5,
      y: 0.5,
    },
    comments: [
      {
        id: "legacy-comment",
        body: "Комментарий без сохранённого маршрута",
        author: { id: "fixture", name: "Участник" },
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 86400000).toISOString(),
        canDelete: true,
        captureState: "none",
        attachments: [],
      },
    ],
  });
  await page.goto(origin + `/sites/${siteId}/guide?mode=demo#summary`);
  const frame = page.frameLocator("iframe");
  const widget = frame.locator("[data-review-widget]");
  await widget.getByRole("button", { name: /^Комментарии/ }).click();
  await widget
    .getByRole("button")
    .filter({ hasText: "Комментарий без сохранённого маршрута" })
    .click();
  await widget.getByRole("button", { name: "Показать блок" }).click();
  await expect(page).toHaveURL(origin + pagePath);
  await expectAligned(
    widget.locator('[data-review-highlight="reveal"]'),
    frame.getByRole("heading", { name: "Анализ крови" }),
  );
});

test("комментарий в sandbox привязан к вложенному элементу карточки", async ({
  page,
  context,
}) => {
  await mockSite(context);
  await page.goto(origin + pagePath);
  const frame = page.frameLocator("iframe");
  const widget = frame.locator("[data-review-widget]");
  const target = frame.locator("article p strong");
  await widget.getByRole("button", { name: /^Комментарии/ }).click();
  await widget.getByRole("button", { name: /Выбрать блок/ }).click();
  await target.hover();
  await expectAligned(widget.locator('[data-review-highlight="pick"]'), target);
  await target.click();
  await expectAligned(
    widget.locator('[data-review-highlight="selected"]'),
    target,
  );
  const body = "Уточнить срок готовности";
  await widget.getByRole("textbox", { name: "Комментарий" }).fill(body);
  const submitted = page.waitForRequest(
    (request) =>
      request.method() === "POST" && request.url().endsWith("/threads"),
  );
  await widget.getByRole("button", { name: "Отправить" }).click();
  const payload = (await submitted).postDataJSON();
  expect(payload).toMatchObject({
    body,
    anchor: {
      key: '[data-review-id="test-card"] > p > strong',
      selector: '[data-review-id="test-card"] > p > strong',
      label: "<strong>",
    },
    context: { surface: "site" },
  });
  await expect(widget.getByText(body, { exact: true })).toBeVisible();
});

test("заголовок и пункт списка выбираются через стрелки рядом с рамкой", async ({
  page,
  context,
}) => {
  await mockSite(context);
  await page.goto(origin + pagePath);
  const frame = page.frameLocator("iframe");
  const widget = frame.locator("[data-review-widget]");
  const preview = widget.locator('[data-review-highlight="pick"]');
  const controls = widget.getByRole("group", { name: "Уточнить элемент" });
  const parent = controls.getByRole("button", { name: "Родительский элемент" });
  const child = controls.getByRole("button", { name: "Дочерний элемент" });
  const confirm = controls.getByRole("button", {
    name: "Подтвердить выбор элемента",
  });
  const card = frame.locator("article");
  const heading = card.getByRole("heading", { name: "Анализ крови" });
  const item = card.getByRole("listitem").first();
  const lead = item.locator("strong");

  await widget.getByRole("button", { name: /^Комментарии/ }).click();
  await widget.getByRole("button", { name: /Выбрать блок/ }).click();
  await heading.hover();
  await expectAligned(preview, heading);
  await parent.click();
  await expectAligned(preview, card);
  await child.click();
  await expectAligned(preview, heading);
  await lead.hover();
  await expectAligned(preview, lead);
  await parent.click();
  await expectAligned(preview, item);
  await confirm.click();
  await expectAligned(
    widget.locator('[data-review-highlight="selected"]'),
    item,
  );

  await widget
    .getByRole("textbox", { name: "Комментарий" })
    .fill("Проверить пункт");
  const submitted = page.waitForRequest(
    (request) =>
      request.method() === "POST" && request.url().endsWith("/threads"),
  );
  await widget.getByRole("button", { name: "Отправить" }).click();
  expect((await submitted).postDataJSON().anchor).toMatchObject({
    key: '[data-review-id="test-card"] > ul > li:nth-of-type(1)',
    selector: '[data-review-id="test-card"] > ul > li:nth-of-type(1)',
    label: "<li>",
  });
});

test("без доступа показывает отказ и не открывает фрейм", async ({
  page,
  context,
}) => {
  await mockSite(context, true);
  await page.goto(origin + pagePath);
  await expect(
    page.getByText("Проект недоступен", { exact: true }),
  ).toBeVisible();
  await expect(page.locator("iframe")).toHaveCount(0);
});

test("показ блока переводит на другой HTML-документ опубликованного сайта", async ({
  page,
  context,
}) => {
  await mockSite(context, false, true);
  await page.goto(origin + pagePath);
  const frame = page.frameLocator("iframe");
  const widget = frame.locator("[data-review-widget]");
  const heading = frame.getByRole("heading", { name: "Анализ крови" });
  const body = "Замечание к руководству";
  await widget.getByRole("button", { name: /^Комментарии/ }).click();
  await widget.getByRole("button", { name: /Выбрать блок/ }).click();
  await heading.click();
  await widget.getByRole("textbox", { name: "Комментарий" }).fill(body);
  await widget.getByRole("button", { name: "Отправить" }).click();
  await expect(widget.getByText(body, { exact: true })).toBeVisible();

  await page.goto(`${origin}/sites/${siteId}/overview.html`);
  await expect(frame.getByRole("heading", { name: "Обзор" })).toBeVisible();
  await widget.getByRole("button", { name: /^Комментарии/ }).click();
  await widget.getByRole("button", { name: "Эта страница" }).click();
  await widget.getByRole("button").filter({ hasText: body }).click();
  const listPaused = Promise.withResolvers();
  await page.route("**/threads?**", async (route) => {
    if (route.request().method() === "GET") await listPaused.promise;
    await route.fallback();
  });
  try {
    await widget.getByRole("button", { name: "Показать блок" }).click();
    await expect(page).toHaveURL(origin + pagePath);
    await expect(widget.getByText(body, { exact: true })).toBeVisible();
    await expectAligned(
      widget.locator('[data-review-highlight="reveal"]'),
      heading,
    );
    await expect(widget.getByRole("dialog")).toBeVisible();
  } finally {
    listPaused.resolve();
  }
});

test("снимок обводит элемент на отрисованной копии после скрытия полей", async ({
  page,
  context,
}) => {
  await context.addInitScript(() => {
    const encode = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (...args) {
      const pixels = this.getContext("2d").getImageData(
        0,
        0,
        this.width,
        this.height,
      ).data;
      const bounds = (color) => {
        let left = this.width,
          top = this.height,
          right = -1,
          bottom = -1;
        for (let i = 0; i < pixels.length; i += 4) {
          if (
            pixels[i] !== color[0] ||
            pixels[i + 1] !== color[1] ||
            pixels[i + 2] !== color[2]
          )
            continue;
          const x = (i / 4) % this.width;
          const y = Math.floor(i / 4 / this.width);
          left = Math.min(left, x);
          top = Math.min(top, y);
          right = Math.max(right, x);
          bottom = Math.max(bottom, y);
        }
        return [left, top, right, bottom];
      };
      document.documentElement.dataset.fixtureCapture = JSON.stringify({
        target: bounds([210, 58, 177]),
        frame: bounds([49, 91, 223]),
      });
      return encode.apply(this, args);
    };
  });
  await mockSite(context, false, true);
  await page.goto(origin + `/sites/${siteId}/capture.html`);
  const frame = page.frameLocator("iframe");
  const widget = frame.locator("[data-review-widget]");
  await frame.locator("body").evaluate((el) => {
    const canvas = el.ownerDocument.createElement("canvas");
    el.append(canvas);
    canvas.toDataURL = () => {
      el.dataset.canvasRead = "yes";
      return "data:,";
    };
  });
  await widget.getByRole("button", { name: /^Комментарии/ }).click();
  await widget.getByRole("button", { name: /Выбрать блок/ }).click();
  await frame.getByText("Нужный заголовок", { exact: true }).click();
  await widget
    .getByRole("textbox", { name: "Комментарий" })
    .fill("Проверить рамку");
  await widget.getByRole("button", { name: "Отправить" }).click();
  await expect(
    widget.getByText("Проверить рамку", { exact: true }),
  ).toBeVisible();
  const result = JSON.parse(
    await frame.locator("html").getAttribute("data-fixture-capture"),
  );
  expect(
    await frame.locator("body").getAttribute("data-canvas-read"),
  ).toBeNull();
  const [left, top, right, bottom] = result.target;
  expect(right - left).toBeGreaterThan(170);
  expect(bottom - top).toBeGreaterThan(15);
  for (const [index, coordinate] of result.frame.entries())
    expect(Math.abs(coordinate - result.target[index])).toBeLessThan(8);
});

test("выбор версии открывает нужную сборку и сохраняется в ссылке", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await mockSite(context, false, true, undefined, true);
  await page.goto(origin + pagePath);
  const frame = page.frameLocator("iframe");
  const version = page.getByRole("combobox", { name: "Версия сайта" });
  await expect(frame.getByRole("heading", { name: "Сборка 2" })).toBeVisible();
  await expect(version).toHaveValue("2");
  const widget = frame.locator("[data-review-widget]");
  await widget.getByRole("button", { name: /^Комментарии/ }).click();
  const toolbar = widget.getByRole("toolbar");
  await expect(
    toolbar.getByRole("button", { name: /Выбрать блок/ }),
  ).toBeVisible();
  await expect
    .poll(async () => {
      const picker = await version.boundingBox();
      const controls = await toolbar.boundingBox();
      return (
        picker &&
        controls &&
        (picker.x + picker.width <= controls.x ||
          picker.y + picker.height <= controls.y)
      );
    })
    .toBe(true);
  await version.selectOption("1");
  await expect(frame.getByRole("heading", { name: "Сборка 1" })).toBeVisible();
  await expect(page).toHaveURL(
    origin + `/sites/${siteId}/guide?mode=demo&__notemora_version=1#intro`,
  );
  await page.reload();
  await expect(frame.getByRole("heading", { name: "Сборка 1" })).toBeVisible();
  await expect(version).toHaveValue("1");
  await version.selectOption("2");
  await expect(frame.getByRole("heading", { name: "Сборка 2" })).toBeVisible();
});

async function livePair(page) {
  await page.getByLabel("Сравнить с версией").selectOption("1");
  await expect(page.getByLabel("Снимок новой версии")).toBeVisible();
  await page.getByRole("button", { name: "Рядом" }).click();
  await page.getByRole("button", { name: "Подсветка изменений" }).click();
  await expect(page.locator(".comparing iframe:visible")).toHaveCount(2);
}
async function recapture(page) {
  await page.getByRole("button", { name: "Подсветка изменений" }).click();
  await page.getByRole("button", { name: "Обновить снимки" }).click();
  await expect(page.getByLabel("Снимок новой версии")).toBeVisible();
}
test("сравнение двух сборок на одном маршруте и возврат", async ({
  page,
  context,
}) => {
  await mockSite(context, false, true, undefined, true);
  await page.addInitScript(() => {
    if (window === top) localStorage.setItem("notemora.theme", "dark");
  });
  await page.goto(origin + pagePath);
  await page.route(
    origin + "/api/v1/projects/demo/sites/" + siteId + "/diff?**",
    (route) =>
      route.fulfill({
        json: { added: [], removed: [], changed: ["index.html"], unchanged: 1 },
      }),
  );
  await livePair(page);
  for (const n of [1, 2])
    await expect(
      page
        .frameLocator('iframe[title="Версия ' + n + '"]')
        .getByRole("heading", { name: "Сборка " + n }),
    ).toBeVisible();
  await expect(
    page
      .frameLocator('iframe[title="Версия 1"]')
      .getByRole("button", { name: /Комментарии/ }),
  ).toBeVisible();
  for (const n of [1, 2])
    await expect(
      page
        .frameLocator('iframe[title="Версия ' + n + '"]')
        .locator("[data-review-widget]"),
    ).toHaveAttribute("data-theme", "dark");
  for (const n of [1, 2]) {
    await page
      .frameLocator('iframe[title="Версия ' + n + '"]')
      .locator("body")
      .evaluate((body, n) => {
        body.querySelector("h1").textContent = "Прототип";
        body.insertAdjacentHTML(
          "beforeend",
          '<div style="height:1800px"></div><section style="font:22px system-ui;padding:40px;background:#f4f6fb;height:560px"><h2>Запись на приём</h2><p>Понедельник, 14 декабря</p><p style="font-size:36px;font-weight:bold">' +
            (n === 1 ? "10:30" : "11:45") +
            '</p><button style="font:inherit;border:none;border-radius:12px;padding:12px 24px;color:white;background:' +
            (n === 1 ? "#3451cd" : "#157f70") +
            '">Записаться</button></section>',
        );
        window.scrollTo(0, n * 250);
      }, n);
  }
  await recapture(page);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const canvas = page.getByLabel("Снимок новой версии");
  await expect(canvas).toBeVisible({ timeout: 14000 });
  expect(await canvas.evaluate((el) => el.height)).toBeGreaterThan(1800);
  await page.getByRole("button", { name: "Следующее изменение" }).click();
  await expect
    .poll(() => canvas.evaluate((el) => el.getBoundingClientRect().top))
    .toBeLessThan(-500);
  if (
    process.env.NOTEMORA_SCREENSHOTS &&
    context.browser()?.browserType().name() === "chromium"
  )
    await page.screenshot({
      path: process.env.NOTEMORA_SCREENSHOTS + "/highlight.png",
    });
  await expect(page.locator(".diff-stack canvas:visible")).toHaveCount(2);
  await expect(canvas).toHaveAttribute("data-version", "2");
  const pair = await page
    .locator(".diff-stack canvas")
    .evaluateAll((nodes) => nodes.map((el) => el.getBoundingClientRect()));
  expect(pair[0].right).toBeLessThanOrEqual(pair[1].left);
  expect(pair[0].top).toBe(pair[1].top);
  const position = () =>
    page.locator(".diff-scroll").evaluate((el) => el.scrollTop);
  const beforeComment = await position();
  expect(beforeComment).toBeGreaterThan(500);
  await page.locator('.change-zone[aria-current="true"]').click();
  const thread = page.frameLocator(".primary-view");
  await expect(
    thread.getByRole("textbox", { name: "Комментарий" }),
  ).toBeVisible();
  await thread.getByRole("button", { name: "Закрыть комментарии" }).click();
  await expect(page.locator("iframe.primary-view")).toBeHidden();
  expect(await position()).toBe(beforeComment);
  await page.getByText(/^Файлы/).click();
  await expect(page.getByText("index.html", { exact: true })).toBeVisible();
  await page.getByText(/^Файлы/).click();
  for (const width of [1366, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 480 : 820 });
    const viewer = page.locator(".comparing");
    expect(await viewer.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(
      0,
    );
    if (
      process.env.NOTEMORA_SCREENSHOTS &&
      context.browser()?.browserType().name() === "chromium"
    )
      await page.screenshot({
        path: process.env.NOTEMORA_SCREENSHOTS + "/diff-" + width + ".png",
      });
  }
  await page.getByRole("button", { name: "Обновить снимки" }).click();
  await expect(canvas).toBeVisible({ timeout: 14000 });
  await page.setViewportSize({ width: 1280, height: 850 });
  await page
    .getByRole("button", { name: "Подсветка изменений", exact: true })
    .click();
  await page.setViewportSize({ width: 390, height: 850 });
  await expect(page.locator(".comparing iframe:visible")).toHaveCount(2);
  await page.getByRole("button", { name: "Одна версия" }).click();
  await expect(page.locator('iframe[title="Версия 2"]')).toBeVisible();
  await expect(page.locator('iframe[title="Версия 1"]')).toBeHidden();
  await page.getByLabel("Сравнить с версией").selectOption("");
  await expect(page.locator("iframe")).toHaveCount(1);
});

test("сравнение двух страниц разной высоты, приватные данные и повторный снимок", async ({
  page,
  context,
}) => {
  await mockSite(context, false, true, undefined, true);
  await page.route(
    origin + "/api/v1/projects/demo/sites/" + siteId + "/diff?**",
    (route) =>
      route.fulfill({
        json: { added: ["page.html"], changed: [], removed: [], unchanged: 0 },
      }),
  );
  await page.goto(origin + pagePath);
  await livePair(page);
  const body = (n) =>
    page.frameLocator('iframe[title="Версия ' + n + '"]').locator("body");
  for (const n of [1, 2]) {
    await expect(body(n).locator("h1")).toHaveText("Сборка " + n);
    await body(n).evaluate((el, n) => {
      el.querySelector("h1").textContent = "Обзор";
      el.insertAdjacentHTML(
        "beforeend",
        '<div data-review-private style="position:absolute;top:0;width:100%;height:100px;background:' +
          (n === 1 ? "red" : "blue") +
          '"></div><div id="tail" style="height:' +
          (n === 1 ? 4000 : 5500) +
          'px"></div>',
      );
    }, n);
  }
  await recapture(page);
  const canvas = page.getByLabel("Снимок новой версии");
  await expect(canvas).toBeVisible({ timeout: 14000 });
  expect(
    await canvas.evaluate((el) => el.width * el.height),
  ).toBeLessThanOrEqual(4000000);
  await page.getByRole("button", { name: "Следующее изменение" }).click();
  await expect
    .poll(() => canvas.evaluate((el) => el.getBoundingClientRect().top))
    .toBeLessThan(-2000);
  await body(2).evaluate(
    (el) => (el.querySelector("#tail").style.height = "4000px"),
  );
  await page.getByRole("button", { name: "Обновить снимки" }).click();
  await expect(page.getByText("Снимки совпадают", { exact: true })).toBeVisible(
    {
      timeout: 14000,
    },
  );
  // Если новая страница короче, удалённая область заштрихована только на ней.
  await body(2).evaluate(
    (el) => (el.querySelector("#tail").style.height = "2500px"),
  );
  await page.getByRole("button", { name: "Обновить снимки" }).click();
  await expect(
    page.getByRole("button", { name: "Следующее изменение" }),
  ).toBeVisible();
  const colors = await page.locator(".diff-stack canvas").evaluateAll((nodes) =>
    nodes.map((el) => {
      const row = el
        .getContext("2d")
        .getImageData(40, el.height - 60, 32, 1).data;
      return new Set(row.filter((_, index) => index % 4 === 1)).size;
    }),
  );
  expect(colors).toEqual([1, 2]);
  await body(2).evaluate(
    (el) => (el.querySelector("#tail").style.height = "35000px"),
  );
  await page.getByRole("button", { name: "Обновить снимки" }).click();
  await expect(page.getByRole("alert")).toContainText("Размеры страниц");
  await page.getByText(/^Файлы/).click();
  await expect(page.getByText("page.html", { exact: true })).toBeVisible();
});

test.describe("сенсорный просмотр", () => {
  test.use({ hasTouch: true, isMobile: true });
  test("мобильные различия открываются напрямую и из моей работы", async ({
    page,
    context,
    browserName,
  }) => {
    await page.setViewportSize({ width: 320, height: 480 });
    await mockSite(context, false, true, undefined, true);
    const targets = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/api/site-access/sandbox"))
        targets.push(r.postDataJSON().target);
    });
    await page.route(
      origin + "/api/v1/projects/demo/sites/" + siteId + "/diff?**",
      (r) =>
        r.fulfill({
          json: {
            added: [],
            removed: [],
            changed: ["index.html"],
            unchanged: 0,
          },
        }),
    );
    await page.goto(origin + pagePath);
    const direct = page.getByLabel("Сравнить с версией");
    await expect(direct).toBeVisible();
    const bar = page.locator(".published-site-version");
    const frame = page.locator("iframe.primary-view");
    await expect(
      page
        .frameLocator("iframe.primary-view")
        .getByRole("heading", { level: 1 }),
    ).toBeVisible();
    expect(
      (await bar.boundingBox()).y + (await bar.boundingBox()).height,
    ).toBeLessThanOrEqual((await frame.boundingBox()).y);
    if (process.env.NOTEMORA_SCREENSHOTS && browserName === "chromium")
      await page.screenshot({
        path: process.env.NOTEMORA_SCREENSHOTS + "/viewer-320.png",
      });
    await direct.selectOption("1");
    const snapshot = page.getByLabel("Снимок новой версии");
    await expect(snapshot).toBeVisible({ timeout: 15000 });
    await expect(
      page.getByRole("button", { name: "Одна версия" }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      page.getByRole("button", { name: "Следующее изменение" }),
    ).toHaveCount(0);
    for (const [width, height] of [
      [320, 480],
      [390, 844],
      [740, 320],
      [820, 1180],
    ]) {
      await page.setViewportSize({ width, height });
      await expect
        .poll(() => snapshot.evaluate((el) => el.width))
        .toBe(Math.max(width > 760 ? Math.floor(width / 2) : width, 508));
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBe(width);
      expect(
        await page.locator(".diff-scroll").evaluate((el) => el.clientHeight),
      ).toBeGreaterThan(120);
      if (process.env.NOTEMORA_SCREENSHOTS && browserName === "chromium")
        await page.screenshot({
          path: process.env.NOTEMORA_SCREENSHOTS + "/mobile-" + width + ".png",
        });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Рядом" }).tap();
    await expect(page.getByLabel("Снимок v1", { exact: true })).toBeVisible();
    await expect(snapshot).toBeVisible();
    await page.getByRole("button", { name: "Одна версия" }).tap();
    await expect(snapshot).toBeVisible();
    await page.getByRole("button", { name: /Файлы/ }).tap();
    await expect(page.getByText("index.html", { exact: true })).toBeVisible();
    await direct.selectOption("");
    await expect(direct).toBeFocused();
    await page.goto(
      origin +
        pagePath.replace(
          "#intro",
          "&__notemora_version=2&__notemora_diff=previous#intro",
        ),
    );
    await expect(snapshot).toBeVisible({ timeout: 15000 });
    await page
      .getByRole("button", { name: /Обсудить изменение 1/ })
      .first()
      .tap();
    const newer = page.frameLocator("iframe.primary-view");
    await expect(
      newer.getByRole("textbox", { name: "Комментарий" }),
    ).toBeVisible();
    await expect(newer.getByText(/v1 → v2/)).toBeVisible();
    await expect(newer.getByRole("toolbar")).toBeHidden({ timeout: 800 });
    if (process.env.NOTEMORA_SCREENSHOTS && browserName === "chromium")
      await page.screenshot({
        path: process.env.NOTEMORA_SCREENSHOTS + "/comment-390.png",
      });
    await newer.getByRole("button", { name: "Закрыть комментарии" }).tap();
    await expect(page.locator("iframe.primary-view")).toBeHidden();
    await expect(snapshot).toBeVisible();
    await page.getByRole("button", { name: "Подсветка изменений" }).tap();
    await expect(newer.getByRole("toolbar")).toBeVisible();
    expect(targets.length).toBeGreaterThanOrEqual(4);
    expect(targets.every((t) => t === "/guide?mode=demo#intro")).toBeTruthy();
  });
});

test("подсветка учитывает рисунок canvas, сохраняя приватность", async ({
  page,
  context,
}) => {
  await mockSite(context, false, true, undefined, true);
  await page.route(
    origin + "/api/v1/projects/demo/sites/" + siteId + "/diff?**",
    (r) =>
      r.fulfill({
        json: { added: [], removed: [], changed: ["index.html"], unchanged: 0 },
      }),
  );
  await page.goto(origin + pagePath);
  await livePair(page);
  const body = (n) =>
    page.frameLocator('iframe[title="Версия ' + n + '"]').locator("body");
  for (const n of [1, 2]) {
    await expect(body(n).locator("h1")).toHaveText("Сборка " + n);
    await body(n).evaluate((el, n) => {
      el.querySelector("h1").textContent = "Версия";
      el.insertAdjacentHTML(
        "beforeend",
        '<canvas data-review-private width="100" height="100"></canvas><div style="height:1500px"></div><canvas width="100" height="100"></canvas>',
      );
      // Браузер может приостановить кадры в скрытом iframe.
      window.requestAnimationFrame = () => 0;
      const [privateCanvas, visible] = el.querySelectorAll("canvas");
      if (n === 1) {
        privateCanvas.getContext("2d").fillRect(0, 0, 100, 100);
        visible.getContext("2d").fillRect(10, 10, 80, 80);
      }
    }, n);
  }
  await recapture(page);
  await expect(page.getByLabel("Снимок новой версии")).toBeVisible({
    timeout: 15000,
  });
  await page
    .getByRole("button", { name: "Следующее изменение" })
    .click({ timeout: 2500 });
  expect(
    await page.locator(".diff-scroll").evaluate((el) => el.scrollTop),
  ).toBeGreaterThan(700);
  await body(1).evaluate((el) =>
    el
      .querySelector("canvas:last-child")
      .getContext("2d")
      .clearRect(0, 0, 100, 100),
  );
  await page.getByRole("button", { name: "Обновить снимки" }).click();
  await expect(
    page.getByText("Снимки совпадают", { exact: true }),
  ).toBeVisible();
});
test("синхронизация страниц переносит прокрутку без повторного открытия", async ({
  page,
  context,
}) => {
  await mockSite(context, false, true, undefined, true);
  await page.addInitScript(() =>
    document.addEventListener("DOMContentLoaded", () => {
      if (window !== top) document.body.style.height = "3200px";
    }),
  );
  let opens = 0;
  page.on("request", (r) => {
    if (r.url().endsWith("/site-access/sandbox") && r.method() === "POST")
      opens++;
  });
  await page.goto(origin + pagePath);
  await livePair(page);
  const secondary = page
    .frameLocator('iframe[title="Версия 1"]')
    .locator("body");
  const primary = page.frameLocator('iframe[title="Версия 2"]').locator("body");
  await expect(secondary.locator("h1")).toHaveText("Сборка 1");
  const sync = page.getByRole("button", { name: "Синхронизировать страницы" });
  const position = () => secondary.evaluate(() => scrollY);
  const leftFrame = page.locator('iframe[title="Версия 1"]');
  const original = await leftFrame.getAttribute("src");
  await secondary.evaluate((el) => (el.dataset.keep = "yes"));
  for (const y of [710, 420]) {
    await primary.evaluate((_, top) => scrollTo(0, top), y);
    await sync.click({ timeout: 2000 });
    await expect.poll(position).toBe(y);
  }
  await expect(secondary).toHaveAttribute("data-keep", "yes");
  expect(opens).toBe(2);
  await secondary.evaluate(() => (location.hash = "#summary"));
  await expect(secondary.locator("article")).toBeHidden();
  await sync.click();
  await expect(secondary.locator("article")).toBeVisible();
  await expect(leftFrame).not.toHaveAttribute("src", original);
  await expect.poll(position).toBe(420);
  expect(opens).toBe(3);
});
test("различия повторяют замер при поздней загрузке блока", async ({
  page,
  context,
}) => {
  await mockSite(context, false, true, undefined, true);
  await page.route(
    origin + "/api/v1/projects/demo/sites/" + siteId + "/diff?**",
    (r) =>
      r.fulfill({
        json: { added: [], removed: [], changed: [], unchanged: 1 },
      }),
  );
  await page.goto(origin + pagePath);
  await livePair(page);
  const secondary = page
    .frameLocator('iframe[title="Версия 1"]')
    .locator("body");
  await secondary.evaluate((el) => {
    let count = 0;
    window.addEventListener(
      "message",
      (e) => {
        if (e.data?.type === "notemora:compare") {
          el.dataset.calls = String(++count);
          el.style.minHeight = "3200px";
        }
      },
      true,
    );
  });
  await recapture(page);
  await expect(page.getByLabel("Снимок новой версии")).toBeVisible({
    timeout: 5000,
  });
  await expect(secondary).toHaveAttribute("data-calls", "2");
});
test("направление синхронизации задаёт последняя прокрутка или нажатие", async ({
  page,
  context,
}) => {
  await mockSite(context, false, true, undefined, true);
  await page.addInitScript(() =>
    document.addEventListener("DOMContentLoaded", () => {
      if (window !== top) document.body.style.height = "3200px";
    }),
  );
  const opens = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/site-access/sandbox") && r.method() === "POST")
      opens.push(r.postDataJSON());
  });
  await page.goto(origin + pagePath);
  await livePair(page);
  const left = page.frameLocator('iframe[title="Версия 1"]').locator("body");
  const right = page.frameLocator('iframe[title="Версия 2"]').locator("body");
  await expect(left.locator("h1")).toHaveText("Сборка 1");
  const sync = page.getByRole("button", { name: "Синхронизировать страницы" });
  await left.locator("h1").hover();
  await page.mouse.wheel(0, 510);
  await expect.poll(() => left.evaluate(() => scrollY)).toBeGreaterThan(300);
  await sync.click();
  await expect
    .poll(() => right.evaluate(() => scrollY), { timeout: 2500 })
    .toBeGreaterThan(300);
  await expect(sync).toContainText("v1 → v2");
  expect(opens.length).toBe(2);
  await right.click({ position: { x: 50, y: 650 } });
  await expect(sync).toContainText("v2 → v1");
  await left.getByText("Итоги").click();
  await expect(left.locator("article")).toBeHidden();
  await left.evaluate(() => scrollTo(0, 645));
  await sync.click();
  await expect(right.locator("article")).toBeHidden();
  await expect.poll(() => right.evaluate(() => scrollY)).toBe(645);
  await expect(page).toHaveURL(origin + pagePath.replace("#intro", "#summary"));
  expect(opens).toHaveLength(3);
  expect(opens[2]).toMatchObject({
    version: 2,
    target: "/guide?mode=demo#summary",
  });
  await sync.click();
  await expect(sync).toBeEnabled();
  expect(opens).toHaveLength(3);
});
test("переключение подсветки сохраняет пару и кэш, справа доступны только новые версии", async ({
  page,
  context,
}) => {
  await mockSite(context, false, true, undefined, true);
  await page.route(origin + "/api/site-access/sandbox", async (route) => {
    const { target, version = 2 } = route.request().postDataJSON();
    const view = new URL(target, origin);
    view.searchParams.set("fixtureVersion", version);
    await route.fulfill({
      json: {
        name: "Сайт",
        url: view.href,
        version,
        projectId: "demo",
        latestVersion: 3,
        versions: [3, 2, 1].map((version) => ({
          version,
          publishedAt: "2026-12-11T13:00:00Z",
        })),
      },
    });
  });
  const openings = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/site-access/sandbox") && r.method() === "POST")
      openings.push(r.postDataJSON().version);
  });
  await page.addInitScript(() =>
    window.addEventListener("message", (e) => {
      if (e.data?.type === "notemora:compare")
        document.body.dataset.captures = String(
          Number(document.body.dataset.captures || 0) + 1,
        );
    }),
  );
  const pairs = [];
  await page.route(
    origin + "/api/v1/projects/demo/sites/" + siteId + "/diff?**",
    (r) => {
      pairs.push(new URL(r.request().url()).search);
      return r.fulfill({
        json: { added: [], removed: [], changed: ["index.html"], unchanged: 0 },
      });
    },
  );
  await page.addInitScript(() =>
    document.addEventListener("DOMContentLoaded", () => {
      if (window !== top) document.body.style.height = "3000px";
    }),
  );
  await page.goto(origin + pagePath);
  await page.getByLabel("Сравнить с версией").selectOption("1");
  await page.getByRole("button", { name: "Рядом" }).click();
  const toggle = page.getByRole("button", {
    name: "Подсветка изменений",
    exact: true,
  });
  const marked = page.getByLabel("Снимок новой версии");
  await expect(marked).toBeVisible();
  await page.locator(".diff-scroll").evaluate((el) => (el.scrollTop = 510));
  const right = page.getByLabel("Версия справа");
  const left = page.getByLabel("Сравнить с версией");
  const firstFrame = page
    .frameLocator('iframe[title="Версия 1"]')
    .locator("body");
  await toggle.click();
  await expect(marked).toBeHidden();
  await expect
    .poll(() => firstFrame.evaluate(() => scrollY), { timeout: 1800 })
    .toBe(510);
  await firstFrame.evaluate(() => scrollTo(0, 690));
  await page.mouse.click(100, 300);
  await toggle.click();
  await expect
    .poll(() => page.locator(".diff-scroll").evaluate((el) => el.scrollTop))
    .toBe(690);
  await expect(marked).toBeVisible();
  await expect(firstFrame).toHaveAttribute("data-captures", "1");
  expect(pairs).toHaveLength(1);
  expect(openings).toHaveLength(2);
  expect(
    await right
      .locator("option")
      .evaluateAll((options) => options.map((o) => o.value)),
  ).toEqual(["3", "2"]);
  await right.selectOption("3");
  await expect(marked).toHaveAttribute("data-version", "3");
  await expect(marked).toBeVisible();
  await left.selectOption("2");
  await expect(right.locator("option")).toHaveCount(1);
  await expect(right).toHaveValue("3");
  await expect(
    page.frameLocator('iframe[title="Версия 2"]').locator("h1"),
  ).toHaveText("Сборка 2");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(marked).toBeVisible();
  await expect(marked).toHaveAttribute("data-version", "3");
  await expect(page.locator(".diff-stack canvas:visible")).toHaveCount(2);
  await expect
    .poll(() => page.locator(".diff-scroll").evaluate((el) => el.scrollTop))
    .toBe(690);
  expect(pairs.at(-1)).toBe("?before=2&after=3");
  await page.getByRole("button", { name: "Одна версия" }).click();
  await expect
    .poll(() => page.locator(".diff-scroll").evaluate((el) => el.scrollTop))
    .toBeGreaterThan(1200);
  await page.getByRole("button", { name: "Рядом" }).click();
  await expect
    .poll(() => page.locator(".diff-scroll").evaluate((el) => el.scrollTop))
    .toBeCloseTo(690, -1);
  await page.locator(".change-zone").first().click();
  const scroll = page.locator(".diff-scroll");
  const currentTop = await scroll.evaluate((el) => el.scrollTop);
  const newer = page.frameLocator('iframe[title="Версия 3"]');
  await expect(newer.getByText(/v2 → v3/)).toBeVisible();
  await newer.getByRole("button", { name: "Закрыть комментарии" }).click();
  await expect(page.locator("iframe.primary-view")).toBeHidden();
  expect(await scroll.evaluate((el) => el.scrollTop)).toBe(currentTop);
  await expect(marked).toBeVisible();
  await expect(page.getByRole("button", { name: "Наложение" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(page.getByRole("slider")).toHaveCount(0);
  await toggle.click();
  await expect(page.locator(".comparing iframe:visible")).toHaveCount(2);
});

test("сравнение с первой версии очищает кэш при навигации и закрытии", async ({
  page,
  context,
}) => {
  await mockSite(context, false, true, undefined, true);
  let reports = 0;
  await page.route(
    origin + "/api/v1/projects/demo/sites/" + siteId + "/diff?**",
    (r) => {
      reports++;
      return r.fulfill({
        json: { added: [], removed: [], changed: [], unchanged: 1 },
      });
    },
  );
  await page.goto(origin + pagePath);
  await page.getByLabel("Версия сайта").selectOption("1");
  await expect(page.frameLocator("iframe").locator("h1")).toHaveText(
    "Сборка 1",
  );
  const open = page.getByLabel("Сравнить с версией");
  await expect(open).toBeDisabled();
  await page.getByLabel("Версия сайта").selectOption("2");
  await open.selectOption("1");
  await expect(open).toHaveValue("1");
  await expect(page.getByLabel("Версия справа")).toHaveValue("2");
  const toggle = page.getByRole("button", {
    name: "Подсветка изменений",
    exact: true,
  });
  const location = await toggle.boundingBox();
  const marked = page.getByLabel("Снимок новой версии");
  await expect(marked).toBeVisible();
  expect((await toggle.boundingBox()).x).toBe(location.x);
  await toggle.click();
  await page
    .frameLocator('iframe[title="Версия 2"]')
    .getByText("Итоги")
    .click();
  await expect(page).toHaveURL(/#summary$/);
  await expect(marked).toHaveCount(0);
  await toggle.click();
  await expect(marked).toBeVisible();
  await expect.poll(() => reports).toBe(2);
  await open.selectOption("");
  await expect(marked).toHaveCount(0);
  await expect(page.locator("iframe")).toHaveCount(1);
  await expect(open).toBeFocused();
});

test("красная область открывает комментарий на блоке новой версии", async ({
  page,
  context,
  browserName,
}) => {
  await mockSite(context, false, true, undefined, true);
  await page.route(
    origin + "/api/v1/projects/demo/sites/" + siteId + "/diff?**",
    (r) =>
      r.fulfill({
        json: { added: [], removed: [], changed: ["index.html"], unchanged: 0 },
      }),
  );
  await page.goto(origin + pagePath);
  await livePair(page);
  const right = page.frameLocator('iframe[title="Версия 2"]');
  const left = page.frameLocator('iframe[title="Версия 1"]');
  await left.locator("h1").evaluate((el) => (el.textContent = "Одинаково"));
  await right.locator("h1").evaluate((el) => {
    el.textContent = "Одинаково";
    el.style.fontSize = "44px";
    el.setAttribute("data-review-id", "hero");
  });
  await left
    .locator("h1")
    .evaluate((el) => el.setAttribute("data-review-id", "hero"));
  await recapture(page);
  await expect(page.getByLabel("Снимок новой версии")).toBeVisible();
  const zone = page.getByRole("button", { name: /Обсудить изменение 1/ });
  await zone.click({ timeout: 2000 });
  const widget = right.locator("[data-review-widget]");
  await expect(widget.getByText(/Текст стал крупнее/)).toBeVisible();
  await expect(left.getByRole("textbox", { name: "Комментарий" })).toHaveCount(
    0,
  );
  if (process.env.NOTEMORA_SCREENSHOTS && browserName === "chromium")
    await page.screenshot({
      path: process.env.NOTEMORA_SCREENSHOTS + "/comment.png",
    });
  await widget
    .getByRole("textbox", { name: "Комментарий" })
    .fill("Проверить размер");
  const post = page.waitForRequest(
    (r) => r.method() === "POST" && r.url().endsWith("/threads"),
  );
  await widget.getByRole("button", { name: "Отправить" }).click();
  const data = (await post).postDataJSON();
  expect(data.anchor.key).toBe("id:hero");
  expect(data.context.sitePath).toBe("/guide?mode=demo&fixtureVersion=2#intro");
  await expect(
    widget.getByText("Проверить размер", { exact: true }),
  ).toBeVisible();
  await widget.getByRole("button", { name: "Закрыть комментарии" }).click();
  await expect(page.locator(".diff-stack")).toBeVisible();
  await zone.press("Enter");
  await expect(
    widget.getByText("Проверить размер", { exact: true }),
  ).toBeVisible();
  await expect(widget.getByText(/Текст стал крупнее/)).toBeVisible();
});

test("пустая левая версия, независимые слои и обсуждение без сброса", async ({
  page,
  context,
  browserName,
}) => {
  await mockSite(context, false, true, undefined, true);
  await page.route("**/diff?**", (r) =>
    r.fulfill({
      json: { added: [], removed: [], changed: ["index.html"], unchanged: 0 },
    }),
  );
  await page.goto(origin + pagePath);
  const left = page.getByLabel("Сравнить с версией"),
    mark = page.getByRole("button", {
      name: "Подсветка изменений",
      exact: true,
    }),
    mix = page.getByRole("button", { name: "Наложение" }),
    slider = page.getByRole("slider");
  await expect(left).toHaveValue("", { timeout: 2000 });
  await expect(page.locator("iframe")).toHaveCount(1);
  await left.selectOption("1");
  await expect(page.locator(".change-zone").first()).toHaveText("1");
  await expect(page.locator(".diff-stack canvas:visible")).toHaveCount(1);
  await page.getByRole("button", { name: "Рядом" }).click();
  const first = page.locator(".diff-stack canvas").first();
  const saved = await first.evaluate((c) => c.toDataURL());
  await mix.click();
  for (const amount of [0, 100, 68]) {
    await slider.fill(String(amount));
    await expect(page.locator(".new-image")).toHaveCSS(
      "opacity",
      String(amount / 100),
    );
  }
  await mark.click();
  await expect(page.locator(".change-zone")).toHaveCount(0);
  await expect(page.locator(".diff-stack")).toBeVisible();
  await mark.click();
  expect(await first.evaluate((c) => c.toDataURL())).toBe(saved);
  if (process.env.NOTEMORA_SCREENSHOTS && browserName === "chromium")
    await page.screenshot({
      path: process.env.NOTEMORA_SCREENSHOTS + "/pair.png",
    });
  await page.locator(".change-zone").first().click();
  const right = page.frameLocator(".primary-view");
  await expect(
    right.getByRole("textbox", { name: "Комментарий" }),
  ).toBeVisible();
  await expect(page.locator(".diff-stack")).toBeVisible();
  await right.getByRole("button", { name: "Закрыть комментарии" }).click();
  await expect(slider).toHaveValue("68");
  await expect(page.locator(".diff-stack")).toBeVisible();
  await left.selectOption("");
  await expect(page.locator("iframe")).toHaveCount(1);
  await expect(page.locator(".primary-view")).toBeVisible();
});

test("сравнение ждёт готовности React даже после загрузки документа", async ({
  page,
  context,
}) => {
  await mockSite(context, false, true, undefined, true);
  await page.addInitScript(() => {
    if (window === top) return;
    document.addEventListener("DOMContentLoaded", () => {
      document.documentElement.dataset.notemoraReady = "false";
    });
    window.addEventListener("message", (e) => {
      if (e.data?.type === "notemora:measure")
        document.body.dataset.measures = String(
          Number(document.body.dataset.measures || 0) + 1,
        );
      if (e.data?.type === "notemora:compare")
        document.body.dataset.captured = "yes";
    });
  });
  await page.goto(origin + pagePath);
  await page.getByLabel("Сравнить с версией").selectOption("1");
  const frames = [1, 2].map((n) =>
    page.frameLocator('iframe[title="Версия ' + n + '"]').locator("body"),
  );
  await expect(frames[0]).toHaveAttribute("data-measures", /^[3-9]|\d{2}/, {
    timeout: 2500,
  });
  for (const body of frames) {
    await expect(body).not.toHaveAttribute("data-captured", "yes");
    await body.evaluate((el) => {
      el.ownerDocument.documentElement.dataset.notemoraReady = "true";
    });
  }
  await expect(page.getByLabel("Снимок новой версии")).toBeVisible();
});
