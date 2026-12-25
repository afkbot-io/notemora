import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { expectAligned } from "./widget-fixture.mjs";

const origin = "https://review.example.test";
const siteId = "11111111-2222-4333-8444-555555555555";
const pagePath = `/sites/${siteId}/guide?mode=demo#intro`;
const frameUrl = `${origin}/guide?mode=demo&__notemora_view=fixture#intro`;
const siteCors = { "access-control-allow-origin": "null" };

async function mockSite(
  context,
  denied = false,
  routed = false,
  initialThread = undefined,
  withVersions = false,
) {
  let savedThread = initialThread;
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
      expect(route.request().method()).toBe("POST");
      expect(await route.request().headerValue("x-csrf-token")).toBe(
        "fixture-csrf",
      );
      const { target, version = 2 } = route.request().postDataJSON();
      expect(route.request().postDataJSON()).toMatchObject({ siteId });
      if (!routed) expect(target).toBe("/guide?mode=demo#intro");
      const view = new URL(target, origin);
      view.searchParams.set("__notemora_view", "fixture");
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

test("сравнение двух сборок на одном маршруте и возврат", async ({
  page,
  context,
}) => {
  await mockSite(context, false, true, undefined, true);
  await page.addInitScript(() => {
    if (window === top) localStorage.setItem("notemora.theme", "dark");
  });
  await page.goto(origin + pagePath);
  await page.getByRole("button", { name: "Сравнить версии" }).click();
  for (const n of [1, 2])
    await expect(
      page
        .frameLocator('iframe[title="Версия ' + n + '"]')
        .getByRole("heading", { name: "Сборка " + n }),
    ).toBeVisible();
  await page.route(
    origin + "/api/v1/projects/demo/sites/" + siteId + "/diff?**",
    (route) =>
      route.fulfill({
        json: { added: [], removed: [], changed: ["index.html"], unchanged: 1 },
      }),
  );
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
  await page.getByRole("button", { name: "Различия" }).click();
  await expect(page.getByText("index.html", { exact: true })).toBeVisible();
  await expect(page.getByRole("dialog").locator("canvas")).toBeVisible({
    timeout: 11000,
  });
  await expect(page.getByText(/Красным отмечены/)).toBeVisible();
  for (const width of [1366, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 480 : 820 });
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(
      0,
    );
    if (
      process.env.NOTEMORA_SCREENSHOTS &&
      page.context().browser()?.browserType().name() === "chromium"
    )
      await dialog.screenshot({
        path:
          process.env.NOTEMORA_SCREENSHOTS + "/dialogs/35-" + width + ".png",
      });
  }
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Закрыть" })
    .click();
  await page.setViewportSize({ width: 390, height: 850 });
  await page.getByRole("button", { name: "Показать версию 1" }).click();
  await expect(page.locator('iframe[title="Версия 1"]')).toBeVisible();
  await expect(page.locator('iframe[title="Версия 2"]')).toBeHidden();
  await page.getByRole("button", { name: "Закрыть сравнение" }).click();
  await expect(page.locator("iframe")).toHaveCount(1);
});
