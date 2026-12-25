import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";

const origin = "https://notemora.example.test";
const projectId = "11111111-2222-4333-8444-555555555555";
const project = {
  id: projectId,
  name: "ДлинноеНазвание".repeat(7),
  role: "owner",
  origins: [`https://${"prototype".repeat(6)}.example.test`],
};
const token = {
  id: "token-fixture",
  name: "ТокенБезПробелов".repeat(6),
  projectIds: [projectId],
  scopes: ["sites:publish"],
  createdAt: "2025-01-01T10:00:00Z",
  expiresAt: "2025-02-01T10:00:00Z",
  lastUsedAt: null,
  revoked: false,
};

test.beforeEach(async ({ context }) => {
  await context.route(`${origin}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const responses = {
      "/api/auth/me": {
        csrfToken: "fixture",
        user: {
          id: "owner",
          name: "Владелец",
          email: "owner@example.test",
          active: true,
          state: "active",
          owner: true,
        },
      },
      "/api/projects": [project],
      "/api/tokens": [token],
      "/api/auth/sessions": [],
      [`/api/v1/projects/${projectId}/sites`]: [],
      [`/api/v1/projects/${projectId}/site-folders`]: [],
      [`/api/projects/${projectId}/groups`]: [],
      [`/api/projects/${projectId}/members`]: [],
      "/api/notifications": [],
      "/api/groups": [],
      "/api/users": [],
      "/api/notifications/work": { items: [], nextOffset: null },
      [`/api/v1/projects/${projectId}/threads`]: {
        threads: [],
        nextCursor: null,
      },
    };
    if (path in responses) return route.fulfill({ json: responses[path] });
    const asset =
      path.startsWith("/assets/") ||
      [
        "/manifest.webmanifest",
        "/sw.js",
        "/favicon.svg",
        "/apple-touch-icon.png",
      ].includes(path) ||
      path.endsWith(".md")
        ? path.slice(1)
        : "index.html";
    return route.fulfill({
      path: fileURLToPath(
        new URL(`../../apps/web/dist/${asset}`, import.meta.url),
      ),
    });
  });
});

test("администратор удаляет проект после подтверждения", async ({ page }) => {
  let deleted = false;
  await page.route(`${origin}/api/projects`, (route) =>
    route.fulfill({ json: deleted ? [] : [project] }),
  );
  await page.route(`${origin}/api/projects/${projectId}`, (route) => {
    expect(route.request().method()).toBe("DELETE");
    deleted = true;
    return route.fulfill({ status: 204 });
  });
  await page.goto(`${origin}/projects?project=${projectId}`);
  await page.getByRole("button", { name: "Удалить проект" }).click();
  const confirm = page.getByRole("dialog", { name: "Удалить проект" });
  await expect(confirm.getByText(/сайты и обсуждения/i)).toBeVisible();
  expect(deleted).toBe(false);
  await confirm.getByRole("button", { name: "Удалить проект" }).click();
  await expect(
    page.getByRole("heading", { name: "Нет проектов" }),
  ).toBeVisible();
  expect(deleted).toBe(true);
  await expect(page).toHaveURL(`${origin}/projects`);
});

test("обсуждения сгруппированы по сайтам и фильтруются по ответственному", async ({
  page,
}) => {
  const alex = {
    id: "7b9d1c04-28ce-4a96-bc20-91829f679a04",
    name: "Алексей",
    email: "alex@example.test",
    active: true,
    state: "active",
    owner: false,
    role: "member",
  };
  const stamp = "2026-12-10T09:00:00Z";
  const makeThread = (id, siteName, label) => ({
    id,
    context: {
      surface: "site",
      siteId: "site-" + id,
      siteName,
      pageTitle: "Главная",
      pageKey: "/",
      build: "v1",
    },
    anchor: { label, selector: "main" },
    assignee: null,
    comments: [
      {
        id: "comment-" + id,
        body: "Комментарий · " + label,
        author: { id: alex.id, name: alex.name },
        createdAt: stamp,
        expiresAt: stamp,
        canDelete: true,
        captureState: "none",
        attachments: [],
      },
    ],
  });
  const first = makeThread("first", "Прототип корзины", "Цена");
  const second = makeThread("second", "Прототип каталога", "Карточка");
  const prefix = `${origin}/api/v1/projects/${projectId}/threads`;
  await page.route(`${origin}/api/projects/${projectId}/members`, (route) =>
    route.fulfill({ json: [alex] }),
  );
  await page.route(`${prefix}?**`, (route) => {
    const filter = new URL(route.request().url()).searchParams.get("assignee");
    return route.fulfill({
      json: {
        threads: filter
          ? [first, second].filter(({ assignee }) =>
              filter === "unassigned" ? !assignee : assignee?.id === filter,
            )
          : [first, second],
        nextCursor: null,
      },
    });
  });
  await page.route(`${prefix}/first/assignee`, (route) => {
    expect(route.request().method()).toBe("PATCH");
    expect(route.request().postDataJSON()).toEqual({ assigneeId: alex.id });
    first.assignee = { id: alex.id, name: alex.name };
    return route.fulfill({ json: first });
  });
  await page.setViewportSize({ width: 390, height: 850 });
  await page.goto(origin);
  const list = page.getByRole("region", { name: "Обсуждения", exact: true });
  await expect(
    list.getByRole("heading", { name: "Прототип корзины" }),
  ).toBeVisible();
  await expect(
    list.getByRole("heading", { name: "Прототип каталога" }),
  ).toBeVisible();
  await list.getByRole("button", { name: /Цена/ }).click();
  await page
    .getByRole("combobox", { name: "Ответственный", exact: true })
    .selectOption(alex.id);
  await expect(
    list.getByRole("button", { name: /Цена.*Алексей/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: /^Фильтры/ }).click();
  await page
    .getByRole("combobox", { name: "Фильтр по ответственному" })
    .selectOption(alex.id);
  await expect(page).toHaveURL(new RegExp(`assignee=${alex.id}`));
  await page.reload();
  await page.getByRole("button", { name: /^Фильтры/ }).click();
  await expect(
    page.getByRole("combobox", { name: "Фильтр по ответственному" }),
  ).toHaveValue(alex.id);
  await expect(
    list.getByRole("heading", { name: "Прототип каталога" }),
  ).toHaveCount(0);
  await expect(
    list.getByRole("heading", { name: "Прототип корзины" }),
  ).toBeVisible();
  await page
    .getByRole("combobox", { name: "Фильтр по ответственному" })
    .selectOption("unassigned");
  await expect(
    list.getByRole("heading", { name: "Прототип корзины" }),
  ).toHaveCount(0);
  await expect(
    list.getByRole("heading", { name: "Прототип каталога" }),
  ).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );
});

test("действия на карточке проекта помещаются при ширине 320 пикселей", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 850 });
  await page.goto(origin);
  await page.getByRole("link", { name: "Настройки", exact: true }).click();
  const projectCard = page
    .getByRole("article")
    .filter({ hasText: project.name });
  await expect(projectCard).toBeVisible();
  for (const width of [320, 390, 1050, 1536]) {
    await page.setViewportSize({ width, height: 850 });
    const card = await projectCard.boundingBox();
    for (const action of await projectCard.getByRole("button").all()) {
      const button = await action.boundingBox();
      expect(button.x + button.width).toBeLessThanOrEqual(card.x + card.width);
    }
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(width);
  }
  await page.getByRole("link", { name: "Сайты" }).click();
  await expect(
    page.getByRole("heading", { name: "Сайты", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("combobox", { name: "Проект", exact: true }),
  ).toHaveValue(projectId);
  await page.goBack();
  await expect(projectCard).toBeVisible();
});

test("прямая ссылка на токены, инструкция и конфиг MCP", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 850 });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (value) => {
          window.copiedText = value;
        },
      },
    });
  });
  await page.goto(`${origin}/tokens`);
  await expect(
    page.getByRole("heading", { name: "Доступ агенту", exact: true }),
  ).toBeVisible();
  const guide = page.getByRole("link", { name: "Инструкция для агента" });
  await expect(guide).toHaveAttribute("href", "/agents.md");
  await page
    .getByRole("button", { name: "Копировать ссылку на инструкцию" })
    .click();
  expect(await page.evaluate(() => window.copiedText)).toBe(
    `${origin}/agents.md`,
  );
  await page.getByRole("button", { name: "Копировать URL MCP" }).click();
  expect(await page.evaluate(() => window.copiedText)).toBe(`${origin}/mcp`);
  await expect(
    page.getByRole("link", { name: "Скачать SKILL.md" }),
  ).toHaveAttribute("href", "/skills/notemora/SKILL.md");
  await expect(
    page.getByRole("link", { name: "Скачать review-mcp.py" }),
  ).toHaveCount(0);
  await page.getByText("Показать настройки", { exact: true }).click();
  await expect(page.getByText("API key", { exact: true })).toBeVisible();
  await expect(
    page.getByText("Authorization: Bearer", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Истёк", { exact: true })).toBeVisible();
  await expect(
    page.getByText("Публикация сайтов", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Чтение комментариев", { exact: true }),
  ).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    320,
  );
  await page
    .getByRole("button", { name: "Выпустить токен", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Название", { exact: true }).fill("Тестовый токен");
  await dialog.getByRole("button", { name: "Выпустить токен" }).click();
  await expect(dialog.getByRole("alert")).toHaveText(
    "Выберите хотя бы один проект",
  );
  expect(
    await dialog.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("все шаблоны подключаются по URL MCP без запуска локального процесса", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 850 });
  await page.goto(`${origin}/tokens`);
  const picker = page.getByRole("combobox", {
    name: "MCP-клиент",
    exact: true,
  });
  await expect(picker).toHaveValue("claude");
  await page.getByText("Показать настройки", { exact: true }).click();
  await expect(page.locator("pre")).toHaveCount(0);
  const config = page.locator("pre");
  for (const [client, credential] of [
    ["claude-code", "Bearer ${REVIEW_TOKEN}"],
    ["cursor", "Bearer ${env:REVIEW_TOKEN}"],
    ["vscode", "Bearer ${REVIEW_TOKEN}"],
  ]) {
    await picker.selectOption(client);
    const server = JSON.parse(await config.textContent()).mcpServers.notemora;
    expect(server).toMatchObject({
      url: origin + "/mcp",
      headers: { Authorization: credential },
    });
    expect(server).not.toHaveProperty("command");
    if (client === "claude-code") {
      await expect(
        page.getByText(".claude/skills/notemora/SKILL.md", { exact: true }),
      ).toBeVisible();
    }
  }
  await picker.selectOption("codex");
  await expect(config).toContainText('bearer_token_env_var = "REVIEW_TOKEN"');
  await expect(config).toContainText(`${origin}/mcp`);
  await expect(config).not.toContainText("command");
  await picker.selectOption("other");
  await expect(page.getByText(/сервер типа Streamable HTTP/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    320,
  );
});

test("загрузка ZIP в кабинете сразу публикует сайт", async ({ page }) => {
  const name = "Прототип";
  const id = "22222222-3333-4444-8555-666666666666";
  const path = `${origin}/api/v1/projects/${projectId}/sites`;
  const url = `${origin}/sites/${id}/`;
  await page.route(path, async (route) => {
    if (route.request().method() === "GET") return route.fallback();
    return route.fulfill({
      status: 201,
      json: {
        id,
        projectId,
        name,
        version: 1,
        spa: true,
        url,
        publishedAt: "2026-12-09T10:00:00Z",
        expiresAt: "2027-01-08T10:00:00Z",
      },
    });
  });
  await page.goto(`${origin}/sites`);
  await expect(
    page.getByText("Загрузить ZIP для MCP", { exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Опубликовать ZIP" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Название").fill(name);
  await dialog.getByLabel("ZIP со сборкой").setInputFiles({
    name: "demo.zip",
    mimeType: "application/zip",
    buffer: Buffer.from("test fixture"),
  });
  await expect(dialog.getByText("demo.zip", { exact: true })).toBeVisible();
  await dialog.getByLabel("Использовать index.html для маршрутов SPA").check();
  const submitted = page.waitForRequest(
    (request) => request.url() === path && request.method() === "POST",
  );
  await dialog
    .getByRole("button", { name: "Опубликовать", exact: true })
    .click();
  expect((await submitted).headers()["content-type"]).toContain(
    "multipart/form-data",
  );
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("link", { name })).toHaveAttribute("href", url);
  await expect(page.getByRole("status")).toHaveText("Сайт опубликован.");
  await page.route(path + "/" + id, (route) => {
    expect(route.request().postDataJSON()).toEqual({ durationDays: 0 });
    return route.fulfill({
      json: {
        id,
        projectId,
        name,
        version: 1,
        spa: true,
        url,
        publishedAt: "2026-12-09T10:00:00Z",
        durationDays: 0,
        expiresAt: null,
      },
    });
  });
  await page.getByLabel("Действия с сайтом «Прототип»").click();
  await page.getByRole("button", { name: "Изменить срок" }).click();
  await dialog.getByLabel("Бессрочно").check();
  await dialog.getByRole("button", { name: "Сохранить" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page
      .getByRole("listitem")
      .filter({ has: page.getByRole("link", { name }) }),
  ).toContainText("Бессрочно");
});

test("администратор меняет роль другого участника", async ({ page }) => {
  const member = {
    id: "member",
    name: "Участник проекта",
    email: "member@example.test",
    active: true,
    state: "active",
    owner: false,
  };
  let administrator = false;
  await page.route(`${origin}/api/users`, (route) =>
    route.fulfill({ json: [{ ...member, owner: administrator }] }),
  );
  await page.route(`${origin}/api/users/${member.id}/role`, (route) => {
    expect(route.request().method()).toBe("PATCH");
    const body = route.request().postDataJSON();
    administrator = body.owner;
    return route.fulfill({ json: { ...member, owner: administrator } });
  });
  await page.goto(`${origin}/accounts`);
  const row = page.getByRole("listitem").filter({ hasText: member.email });
  await row.getByRole("button", { name: "Сменить роль" }).click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("combobox", { name: "Роль", exact: true })
    .selectOption("admin");
  await dialog.getByRole("button", { name: "Сохранить роль" }).click();
  await expect(
    row.getByText("Администратор сервиса", { exact: true }),
  ).toBeVisible();
  await row.getByRole("button", { name: "Сменить роль" }).click();
  await dialog
    .getByRole("combobox", { name: "Роль", exact: true })
    .selectOption("member");
  await dialog.getByRole("button", { name: "Сохранить роль" }).click();
  await expect(row.getByText("Участник", { exact: true })).toBeVisible();
});

test("администратор приглашает с доступом к выбранному проекту", async ({
  page,
}) => {
  await page.route(`${origin}/api/users`, (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: [] });
    const body = route.request().postDataJSON();
    expect(body.projectId).toBe(projectId);
    expect(body.projectRole).toBe("guest");
    return route.fulfill({
      status: 201,
      json: {
        id: "invitee",
        name: body.name,
        email: body.email,
        active: false,
        owner: false,
        state: "invited",
        activationToken: "synthetic-invitation",
      },
    });
  });
  await page.goto(`${origin}/accounts?project=${projectId}`);
  await page.getByRole("button", { name: "Пригласить участника" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Имя", { exact: true }).fill("Дизайнер");
  await dialog
    .getByLabel("Email", { exact: true })
    .fill("designer@example.test");
  await dialog.getByRole("checkbox", { name: /Добавить в проект/ }).check();
  await dialog
    .getByRole("combobox", { name: "Роль в проекте", exact: true })
    .selectOption("guest");
  await dialog.getByRole("button", { name: "Создать приглашение" }).click();
  await expect(
    dialog.getByRole("heading", { name: "Ссылка активации" }),
  ).toBeVisible();
});

test("гость видит ссылку на сайт своего проекта", async ({ page }) => {
  const id = "22222222-3333-4444-8555-666666666666";
  const url = `${origin}/sites/${id}/`;
  await page.route(`${origin}/api/auth/me`, (route) =>
    route.fulfill({
      json: {
        csrfToken: "fixture",
        user: {
          id: "member",
          name: "Дизайнер",
          email: "member@example.test",
          active: true,
          state: "active",
          owner: false,
        },
      },
    }),
  );
  await page.route(`${origin}/api/projects`, (route) =>
    route.fulfill({ json: [{ ...project, role: "guest" }] }),
  );
  await page.route(`${origin}/api/v1/projects/${projectId}/sites`, (route) =>
    route.fulfill({
      json: [
        {
          id,
          projectId,
          name: "Прототип",
          version: 1,
          spa: false,
          url,
          publishedAt: "2026-12-09T10:00:00Z",
          expiresAt: "2027-01-08T10:00:00Z",
        },
      ],
    }),
  );
  await page.goto(`${origin}/sites`);
  await expect(page.getByRole("link", { name: "Прототип" })).toHaveAttribute(
    "href",
    url,
  );
  await expect(
    page.getByRole("button", { name: "Опубликовать ZIP" }),
  ).toHaveCount(0);
});

test("член команды может публиковать сайты и менять настройки проекта", async ({
  page,
}) => {
  const account = {
    id: "team",
    name: "Член команды",
    email: "team@example.test",
    active: true,
    state: "active",
    owner: false,
  };
  await page.route(`${origin}/api/auth/me`, (route) =>
    route.fulfill({ json: { csrfToken: "fixture", user: account } }),
  );
  await page.route(`${origin}/api/projects`, (route) =>
    route.fulfill({ json: [{ ...project, role: "member" }] }),
  );
  await page.route(`${origin}/api/projects/${projectId}/members`, (route) =>
    route.fulfill({
      json: [
        { ...account, role: "member" },
        { ...account, id: "colleague", name: "Коллега", role: "guest" },
      ],
    }),
  );
  await page.goto(`${origin}/sites`);
  await expect(
    page.getByRole("button", { name: "Опубликовать ZIP" }),
  ).toBeEnabled();
  await page.getByRole("link", { name: "Настройки", exact: true }).click();
  await expect(page.getByRole("button", { name: "Настроить" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Создать проект" }),
  ).toHaveCount(0);
  await page.getByRole("link", { name: "Участники" }).click();
  await expect(page.getByText("Коллега", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Сменить роль" })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("button", { name: "Добавить участника" }),
  ).toHaveCount(0);
  await page.getByRole("link", { name: "Доступ агенту", exact: true }).click();
  await page
    .getByRole("button", { name: "Выпустить токен", exact: true })
    .click();
  await expect(
    page.getByRole("checkbox", {
      name: /Публикация сайтов в выбранных проектах/,
    }),
  ).toBeVisible();
});

test("администратор проекта меняет роль гостя на члена команды", async ({
  page,
}) => {
  const guest = {
    id: "guest",
    name: "Рецензент",
    email: "guest@example.test",
    active: true,
    state: "active",
    owner: false,
    role: "guest",
  };
  const path = `${origin}/api/projects/${projectId}/members`;
  let role = "guest";
  await page.route(path, (route) =>
    route.fulfill({ json: [{ ...guest, role }] }),
  );
  await page.route(`${path}/${guest.id}`, (route) => {
    expect(route.request().method()).toBe("PATCH");
    expect(route.request().postDataJSON()).toEqual({ role: "member" });
    role = "member";
    return route.fulfill({ json: { ...guest, role } });
  });
  await page.goto(`${origin}/projects`);
  await page.getByRole("link", { name: "Участники" }).click();
  const dialog = page.getByRole("dialog");
  const editor = page.getByRole("listitem").filter({ hasText: guest.email });
  await expect(editor.locator(".badge")).toHaveText("Гость");
  await editor.getByRole("button", { name: "Сменить роль" }).click();
  await dialog
    .getByRole("combobox", { name: "Роль в проекте" })
    .selectOption("member");
  await dialog.getByRole("button", { name: "Сохранить роль" }).click();
  await expect(editor.locator(".badge")).toHaveText("Член команды");
});

test("ссылка из уведомления сохраняет обсуждение при обновлении", async ({
  page,
}) => {
  const threadId = "8266247e-3c83-4d7b-bf77-f5f840aa4b6f";
  const prefix = origin + "/api/v1/projects/" + projectId + "/threads";
  await page.route(prefix + "?**", (route) =>
    route.fulfill({ json: { threads: [], nextCursor: null } }),
  );
  await page.route(prefix + "/" + threadId, (route) =>
    route.fulfill({
      json: {
        id: threadId,
        context: {
          surface: "app",
          pageTitle: "Оформление",
          pageKey: "/",
          build: "",
        },
        anchor: { label: "Оплата", selector: "#payment" },
        comments: [],
      },
    }),
  );
  await page.goto(origin + "/?project=" + projectId + "&thread=" + threadId);
  const title = page.getByRole("heading", { name: "Оплата", exact: true });
  await expect(title).toBeVisible();
  await page.getByRole("button", { name: "Обновить", exact: true }).click();
  await expect(title).toBeVisible();
  await page
    .getByRole("searchbox", { name: "Поиск обсуждений" })
    .fill("Доставка");
  await expect(title).toHaveCount(0);
  expect(new URL(page.url()).searchParams.has("thread")).toBe(false);
});

test("каталог сайтов с подпапками, переносом и фильтром по владельцу помещается на телефоне", async ({
  page,
}) => {
  const base = `${origin}/api/v1/projects/${projectId}`;
  const published = {
    id: "prototype",
    projectId,
    name: "Корзина",
    version: 1,
    spa: false,
    url: `${origin}/sites/prototype/`,
    publishedAt: "2026-12-09T10:00:00Z",
    expiresAt: "2027-01-08T10:00:00Z",
    folderId: "design",
    owner: { id: "owner", name: "Владелец" },
  };
  const draft = {
    ...published,
    id: "draft",
    name: "Черновик",
    url: `${origin}/sites/draft/`,
    owner: null,
    folderId: null,
  };
  const sites = [published, draft];
  const folders = [{ id: "design", name: "Дизайн", parentId: null }];
  await page.route(base + "/site-folders", async (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: folders });
    const data = route.request().postDataJSON();
    expect(data).toEqual({ name: "Корзина и оплата", parentId: "design" });
    const result = { ...data, id: "checkout" };
    folders.push(result);
    return route.fulfill({ status: 201, json: result });
  });
  await page.route(base + "/sites", (route) => route.fulfill({ json: sites }));
  await page.route(base + "/sites/prototype", (route) => {
    expect(route.request().method()).toBe("PATCH");
    expect(route.request().postDataJSON()).toEqual({ folderId: "checkout" });
    published.folderId = "checkout";
    return route.fulfill({ json: published });
  });

  await page.setViewportSize({ width: 390, height: 840 });
  await page.goto(`${origin}/sites`);
  const tree = page.getByRole("navigation", { name: "Папки сайтов" });
  await page
    .getByRole("combobox", { name: "Владелец", exact: true })
    .selectOption("none");
  await expect(page.getByRole("link", { name: "Черновик" })).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Корзина", exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("combobox", { name: "Владелец", exact: true })
    .selectOption("owner");

  await tree.getByRole("button", { name: "Папки", exact: true }).click();
  await tree.getByRole("button", { name: "Дизайн", exact: true }).click();
  await page.getByRole("button", { name: "Новая подпапка" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Родительская папка")).toHaveValue("design");
  await dialog.getByLabel("Название").fill("Корзина и оплата");
  await dialog.getByRole("button", { name: "Создать папку" }).click();
  await expect(
    page.getByRole("heading", { name: "Корзина и оплата", exact: true }),
  ).toBeVisible();

  await tree.getByRole("button", { name: "Папки", exact: true }).click();
  await tree.getByRole("button", { name: "Дизайн", exact: true }).click();
  await page.getByLabel("Действия с сайтом «Корзина»").click();
  await page.getByRole("button", { name: "Переместить сайт" }).click();
  await dialog.getByLabel("Куда переместить").selectOption("checkout");
  await dialog
    .getByRole("button", { name: "Переместить", exact: true })
    .click();
  await expect(page.getByRole("status")).toHaveText("Сайт перемещён.");
  await expect(
    page.getByRole("link", { name: "Корзина", exact: true }),
  ).toHaveCount(0);
  await tree.getByRole("button", { name: "Папки", exact: true }).click();
  await tree
    .getByRole("button", { name: "Корзина и оплата", exact: true })
    .click();
  await expect(
    page.getByRole("link", { name: "Корзина", exact: true }),
  ).toHaveAttribute("href", published.url);
  await page.getByRole("button", { name: "Опубликовать ZIP" }).click();
  await expect(
    dialog.getByRole("combobox", { name: "Папка", exact: true }),
  ).toHaveValue("checkout");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );
});

test("проект из левого меню сохраняется между страницами и перезагрузками", async ({
  page,
}) => {
  const other = {
    ...project,
    id: "99999999-2222-4333-8444-555555555555",
    name: "Второй проект",
  };
  const person = (name, id) => ({
    id,
    name,
    email: id + "@example.test",
    role: "member",
    direct: true,
    owner: false,
    state: "active",
    active: true,
  });
  const api = origin + "/api";
  await page.route(api + "/projects", (route) =>
    route.fulfill({ json: [project, other] }),
  );
  for (const [item, member] of [
    [project, person("Первый участник", "employee-a")],
    [other, person("Второй участник", "employee-b")],
  ]) {
    await page.route(api + "/projects/" + item.id + "/members", (route) =>
      route.fulfill({ json: [member] }),
    );
    await page.route(
      api + "/v1/projects/" + item.id + "/site-folders",
      (route) => route.fulfill({ json: [] }),
    );
    await page.route(api + "/v1/projects/" + item.id + "/sites", (route) =>
      route.fulfill({ json: [] }),
    );
  }
  await page.route(api + "/notifications?**", (route) => {
    expect(new URL(route.request().url()).searchParams.get("projectId")).toBe(
      other.id,
    );
    return route.fulfill({ json: [] });
  });
  await page.goto(origin + "/sites");
  const picker = page
    .getByRole("complementary")
    .getByRole("combobox", { name: "Проект", exact: true });
  await picker.selectOption(other.id);
  await expect(
    page
      .getByRole("main")
      .getByRole("combobox", { name: "Проект", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("link", { name: "Настройки", exact: true }).click();
  await page.getByRole("link", { name: "Участники", exact: true }).click();
  await expect(
    page.getByText("Второй участник", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Первый участник", { exact: true })).toHaveCount(
    0,
  );
  await page.route(api + "/notifications/work?**", (route) =>
    route.fulfill({ json: { items: [], nextOffset: null } }),
  );
  await page.getByRole("link", { name: "Моя работа" }).click();
  await page.getByLabel("Область работы").selectOption("project");
  await expect(page.getByText("Нет обсуждений по этому фильтру")).toBeVisible();
  await page.goto(origin + "/notifications?project=" + other.id);
  await expect(page.getByText("Все уведомления прочитаны")).toBeVisible();
  await page.reload();
  await expect(picker).toHaveValue(other.id);
  await page.goto(origin + "/sites");
  await expect(picker).toHaveValue(other.id);
  await page.goto(origin + "/people?project=" + projectId);
  await expect(picker).toHaveValue(projectId);
  await expect(
    page.getByText("Первый участник", { exact: true }),
  ).toBeVisible();
});

test("группа создаётся в каталоге и подключается в настройках проекта", async ({
  page,
}) => {
  let created = false;
  let attached = false;
  const group = {
    id: "example-group",
    name: "Рецензенты",
    role: null,
    editable: true,
    memberCount: 0,
    projectCount: 0,
  };
  const path = `${origin}/api/projects/${projectId}/groups`;
  await page.route(origin + "/api/groups", (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: created ? [group] : [] });
    expect(route.request().postDataJSON()).toEqual({ name: group.name });
    created = true;
    return route.fulfill({ status: 201, json: { id: group.id } });
  });
  await page.route(origin + "/api/groups/" + group.id + "/members", (route) =>
    route.fulfill({ json: [] }),
  );
  await page.route(path, (route) =>
    route.fulfill({ json: [{ ...group, role: attached ? "guest" : null }] }),
  );
  await page.route(path + "/" + group.id, (route) => {
    expect(route.request().method()).toBe("PUT");
    expect(route.request().postDataJSON()).toEqual({ role: "guest" });
    attached = true;
    return route.fulfill({ json: { ok: true } });
  });
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto(origin + "/groups");
  await page.getByRole("button", { name: "Создать группу" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Название группы").fill(group.name);
  await dialog.getByRole("button", { name: "Создать группу" }).click();
  await expect(page.getByRole("heading", { name: group.name })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Подключить группу" }),
  ).toHaveCount(0);
  await page.getByRole("link", { name: "Настройки", exact: true }).click();
  await page.getByRole("button", { name: "Подключить группу" }).click();
  await dialog
    .getByRole("combobox", { name: "Группа", exact: true })
    .selectOption(group.id);
  await dialog.getByRole("button", { name: "Подключить группу" }).click();
  await expect(
    page.getByText("Группа подключена.", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Рецензенты", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );
});

test("обсуждения разных сайтов сохраняют общий порядок по времени сообщений", async ({
  page,
}) => {
  const author = { id: "designer", name: "Дизайнер" };
  const makeThread = (id, siteId, siteName, label, createdAt) => ({
    id,
    context: {
      surface: "site",
      siteId,
      siteName,
      pageTitle: "Главная",
      pageKey: "/",
      build: "v1",
    },
    anchor: { label, selector: "main" },
    comments: [
      {
        id: "comment-" + id,
        body: label,
        author,
        createdAt,
        expiresAt: "2026-12-30T09:00:00Z",
        canDelete: true,
        captureState: "none",
        attachments: [],
      },
    ],
  });
  const threads = [
    makeThread(
      "first",
      "a",
      "Первый сайт",
      "Свежее сообщение",
      "2026-12-11T09:00:00Z",
    ),
    makeThread(
      "second",
      "b",
      "Второй сайт",
      "Среднее сообщение",
      "2026-12-10T09:00:00Z",
    ),
    makeThread(
      "third",
      "a",
      "Первый сайт",
      "Старое сообщение",
      "2026-12-09T09:00:00Z",
    ),
  ];
  const linkedId = "1bf418bd-1e51-4198-a690-9651df224f3f";
  const linked = makeThread(
    linkedId,
    "b",
    "Второй сайт",
    "Обсуждение по ссылке",
    "2026-12-07T09:00:00Z",
  );
  const older = makeThread(
    "fourth",
    "a",
    "Первый сайт",
    "Сообщение со второй страницы",
    "2026-12-08T09:00:00Z",
  );
  await page.route(
    `${origin}/api/v1/projects/${projectId}/threads/${linkedId}`,
    (route) => route.fulfill({ json: linked }),
  );
  await page.route(
    `${origin}/api/v1/projects/${projectId}/threads?**`,
    (route) =>
      route.fulfill({
        json: new URL(route.request().url()).searchParams.has("cursor")
          ? { threads: [threads[2], older, linked], nextCursor: null }
          : { threads, nextCursor: "third" },
      }),
  );
  await page.goto(`${origin}/?thread=${linkedId}`);
  const list = page.getByRole("region", { name: "Обсуждения", exact: true });
  await expect(list.locator(".thread-row strong")).toHaveText([
    "Свежее сообщение",
    "Среднее сообщение",
    "Старое сообщение",
    "Обсуждение по ссылке",
  ]);
  await page.getByRole("button", { name: "Загрузить ещё" }).click();
  await expect(list.locator(".thread-row strong")).toHaveText([
    "Свежее сообщение",
    "Среднее сообщение",
    "Старое сообщение",
    "Сообщение со второй страницы",
    "Обсуждение по ссылке",
  ]);
  threads[0].anchor.label = "После обновления";
  await page.getByRole("button", { name: "Обновить", exact: true }).click();
  await expect(list.locator(".thread-row strong")).toHaveText([
    "После обновления",
    "Среднее сообщение",
    "Старое сообщение",
    "Сообщение со второй страницы",
    "Обсуждение по ссылке",
  ]);
});

test("При недоступном проекте нельзя случайно опубликовать сайт в другом", async ({
  page,
}) => {
  await page.goto(origin + "/sites?project=removed");
  await expect(
    page.getByText("Проект недоступен", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Опубликовать ZIP" }),
  ).toHaveCount(0);
  await page
    .getByRole("combobox", { name: "Проект", exact: true })
    .selectOption(projectId);
  await expect(
    page.getByRole("button", { name: "Опубликовать ZIP" }),
  ).toBeVisible();
});
test("Статус сообщения сохраняется при перезагрузке", async ({ page }) => {
  await page.goto(origin);
  const control = page.getByRole("combobox", { name: "Статус комментария" });
  const sent = page.waitForRequest(
    (request) => new URL(request.url()).searchParams.get("status") === "fixed",
  );
  await control.selectOption("fixed");
  await sent;
  await page.reload();
  await expect(control).toHaveValue("fixed");
});

const workItem = {
  threadId: "33333333-3333-4333-8333-333333333333",
  projectId,
  projectName: "Пример",
  owned: true,
  preview: "Нужно указать валюту",
  assigned: true,
  participated: true,
  mentioned: true,
  unread: 2,
  title: "Цена",
  latest: "2026-12-01T10:00:00Z",
  reviewId: null,
  siteName: "Корзина",
  siteVersion: 2,
};

test("моя работа объединяет события и открывает нужное обсуждение", async ({
  page,
}) => {
  const item = {
    ...workItem,
    comparisonSiteId: projectId,
    sitePath: "/basket?mode=demo#price",
  };
  const threadId = item.threadId;
  await page.route(origin + "/api/notifications/work?**", (route) =>
    route.fulfill({ json: { items: [item], nextOffset: null } }),
  );
  await page.route(
    origin + "/api/notifications/work/" + threadId + "/read",
    (route) => route.fulfill({ status: 204 }),
  );
  await page.setViewportSize({ width: 320, height: 540 });
  await page.goto(origin + "/my-work");
  await expect(
    page.getByRole("link", { name: "Различия с v1" }),
  ).toHaveAttribute(
    "href",
    "/sites/" +
      projectId +
      "/basket?mode=demo&__notemora_version=2&__notemora_diff=previous#price",
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    320,
  );
  const refresh = page.getByRole("button", { name: "Обновить", exact: true });
  const search = page.getByRole("searchbox");
  expect((await refresh.boundingBox()).y).toBe((await search.boundingBox()).y);
  if (
    process.env.NOTEMORA_SCREENSHOTS &&
    page.context().browser()?.browserType().name() === "chromium"
  )
    await page.screenshot({
      path: process.env.NOTEMORA_SCREENSHOTS + "/work-320.png",
      fullPage: true,
    });
  await expect(page.getByRole("link", { name: "Цена" })).toHaveAttribute(
    "href",
    "/?project=" + projectId + "&thread=" + threadId,
  );
  await page.getByRole("button", { name: "Прочитано" }).click();
  await expect(page.getByText("Новых: 2")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Цена" })).toBeVisible();
});

test("моя работа возвращается по смещениям сервера", async ({ page }) => {
  const offsets = [];
  await page.route(origin + "/api/notifications/work?**", (route) => {
    const start = Number(
      new URL(route.request().url()).searchParams.get("offset"),
    );
    offsets.push(start);
    return route.fulfill({
      json: {
        items: [{ ...workItem, title: "Строка " + start }],
        nextOffset: start === 0 ? 7 : start === 7 ? 12 : null,
      },
    });
  });
  await page.goto(origin + "/my-work");
  for (const [name, index] of [
    ["Далее", 7],
    ["Далее", 12],
    ["Назад", 7],
    ["Назад", 0],
  ]) {
    await page.getByRole("button", { name, exact: true }).click();
    await expect(
      page.getByRole("link", { name: "Строка " + index }),
    ).toBeVisible();
  }
  expect(offsets).toEqual([0, 7, 12, 7, 0]);
});

test("моя работа блокирует повторную отметку до ответа сервера", async ({
  page,
}) => {
  const gate = Promise.withResolvers();
  await page.route(origin + "/api/notifications/work?**", (route) =>
    route.fulfill({ json: { items: [workItem], nextOffset: null } }),
  );
  await page.route("**/work/*/read", async (route) => {
    await gate.promise;
    await route.fulfill({ status: 204 });
  });
  await page.goto(origin + "/my-work");
  const mark = page.getByRole("button", { name: "Прочитано", exact: true });
  try {
    await mark.click();
    await expect(mark).toBeDisabled();
  } finally {
    gate.resolve();
  }
  await expect(mark).toHaveCount(0);
});

test("настройки, новая навигация и сохранение темы", async ({ page }) => {
  await page.goto(origin + "/sites");
  await page.getByRole("link", { name: "Настройки", exact: true }).click();
  await page.getByRole("link", { name: "Оформление" }).click();
  await page.getByRole("button", { name: "Тёмная", exact: true }).click();
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.getByRole("button", { name: "Светлая", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.getByRole("button", { name: "Создать проект" }).click();
  await expect(
    page.getByRole("dialog", { name: "Новый проект" }),
  ).toBeVisible();
});

for (const theme of ["light", "dark"])
  test(
    "фитнес интерфейса и галереи " + theme,
    async ({ page, browserName }) => {
      test.setTimeout(90000);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.addInitScript((value) => {
        if (window === top) localStorage.setItem("notemora.theme", value);
      }, theme);
      const sites = ["Витрина", "Заказ", "Доставка", "Профиль"].map(
        (name, i) => ({
          name,
          id: "site" + i,
          projectId,
          version: i + 1,
          spa: false,
          url: origin + "/site/" + i,
          publishedAt: "2026-01-02T00:00:00Z",
          expiresAt: null,
          creator: { id: "owner", name: "Анна Волкова" },
          owner: { id: "owner", name: "Анна Волкова" },
        }),
      );
      const path = origin + "/api/v1/projects/" + projectId + "/sites";
      await page.route(path, (r) => r.fulfill({ json: sites }));
      await page.route(origin + "/api/site-access/sandbox", (r) => {
        const data = r.request().postDataJSON();
        expect(data.preview).toBe(true);
        return r.fulfill({
          json: { url: origin + "/preview?__notemora_view=" + data.siteId },
        });
      });
      await page.route(origin + "/preview?**", (r) => {
        const index = Number(r.request().url().slice(-1));
        return r.fulfill({
          contentType: "text/html; charset=utf-8",
          body: `<style>body{background:${["#e1efe4", "#efe3db", "#dbe7fd", "#efeaff"][index]};padding:8%;color:#213044;font:32px sans-serif}</style> N / Studio <h1>${sites[index].name}</h1>Коллекция 2026`,
        });
      });
      async function shot(name) {
        if (process.env.NOTEMORA_SCREENSHOTS && browserName === "chromium")
          await page.screenshot({
            path:
              process.env.NOTEMORA_SCREENSHOTS +
              "/" +
              name +
              "-" +
              theme +
              ".png",
          });
      }
      for (const route of [
        "",
        "my-work",
        "projects",
        "people",
        "groups",
        "accounts",
        "tokens",
        "appearance",
        "sites",
      ]) {
        await page.goto(origin + "/" + route + "?project=" + projectId);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await expect(page.locator("h1").first()).toBeVisible();
        await expect(page.getByText(/^Загружаем/)).toHaveCount(0);
        await expect(page.locator("html")).toHaveCSS(
          "background-color",
          theme === "light" ? "rgb(245, 247, 251)" : "rgb(17, 21, 29)",
        );
        await expect(page.getByRole("alert")).toHaveCount(0);
        if (route === "sites")
          await expect(page.locator(".site-row")).toHaveCount(4);
        for (const width of [320, 390, 1440, 1800]) {
          await page.setViewportSize({ width, height: 900 });
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - innerWidth,
          );
          expect(overflow, route + "/" + width).toBeLessThanOrEqual(1);
          const nested = await page
            .locator(".app-layout *")
            .evaluateAll((nodes) =>
              nodes
                .filter((node) => {
                  const style = getComputedStyle(node);
                  return (
                    node.clientHeight > 0 &&
                    node.scrollHeight > node.clientHeight + 1 &&
                    ["auto", "scroll"].includes(style.overflowY) &&
                    !node.matches("input,textarea,select")
                  );
                })
                .map((node) => node.className),
            );
          expect(nested, route + "/" + width).toEqual([]);
          const alignment = await page
            .locator(
              ".sidebar .nav-item,.sidebar button,.folder-actions button",
            )
            .evaluateAll((nodes) =>
              nodes.every((node) => {
                const icon = node.querySelector("svg");
                if (!icon || !icon.clientWidth) return true;
                const mid = (el) =>
                  el.getBoundingClientRect().top +
                  el.getBoundingClientRect().height / 2;
                return Math.abs(mid(node) - mid(icon)) <= 1;
              }),
            );
          expect(alignment, route + "/" + width).toBe(true);
          if (route === "sites" && width >= 1440) {
            const count = await page
              .locator(".site-row")
              .evaluateAll(
                (rows) =>
                  rows.filter((r) => r.offsetTop === rows[0].offsetTop).length,
              );
            expect(count).toBe(width === 1440 ? 3 : 4);
          }
          if (width === 1440 || width === 390)
            await shot((route || "threads") + width);
        }
      }
      const menu = page
        .getByRole("button", { name: /Действия с сайтом/ })
        .first();
      await menu.click();
      await page.getByText("Изменить срок", { exact: true }).click();
      const dialog = page.getByRole("dialog");
      const check = dialog.getByRole("checkbox", { name: "Бессрочно" });
      await expect(check).toBeChecked();
      await check.uncheck();
      await expect(dialog.getByRole("spinbutton")).toBeVisible();
      await check.check();
      expect(
        await check.evaluate((input) =>
          Math.abs(
            input.parentElement.getBoundingClientRect().top -
              input.getBoundingClientRect().top,
          ),
        ),
      ).toBeLessThan(12);
      if (process.env.NOTEMORA_SCREENSHOTS && browserName === "chromium")
        await dialog.screenshot({
          path: process.env.NOTEMORA_SCREENSHOTS + "/modal-" + theme + ".png",
        });
      await page.keyboard.press("Escape");
      await menu.click();
      await page
        .getByRole("button", { name: "Открыть публичный доступ" })
        .click();
      await page.route(path + "/site0", (r) => {
        expect(r.request().postDataJSON()).toEqual({ public: true });
        return r.fulfill({
          json: {
            ...sites[0],
            publicUrl: origin + "/?__notemora_view=fixture",
          },
        });
      });
      await dialog
        .getByRole("button", { name: "Открыть публичный доступ" })
        .click();
      await expect(
        page.getByRole("button", { name: "Копировать публичную ссылку" }),
      ).toBeVisible();
      expect(errors).toEqual([]);
    },
  );

for (const theme of ["light", "dark"])
  test("контраст текста и формы авторизации " + theme, async ({ page }) => {
    await page.addInitScript((value) => {
      if (top === window) localStorage.setItem("notemora.theme", value);
    }, theme);
    await page.route(origin + "/api/auth/keycloak", (r) =>
      r.fulfill({ json: { enabled: false } }),
    );
    for (const [path, name] of [
      ["authorize?origin=" + project.origins[0], "Вход в комментарии"],
      ["activate", "Активация"],
      ["", "Вход"],
    ]) {
      if (!path)
        await page.route(origin + "/api/auth/me", (r) =>
          r.fulfill({ status: 401 }),
        );
      await page.goto(origin + "/" + path);
      await expect(
        page.getByRole("heading", { name, exact: true }),
      ).toBeVisible();
      if (!path) await expect(page.getByLabel("Email")).toBeVisible();
      for (const width of [320, 1440]) {
        await page.setViewportSize({ width, height: 800 });
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth - innerWidth,
          ),
          path,
        ).toBeLessThanOrEqual(1);
      }
    }
    const ratios = await page.evaluate(() => {
      const styles = getComputedStyle(document.documentElement);
      function luminance(key) {
        const rgb = styles
          .getPropertyValue("--" + key)
          .trim()
          .slice(1);
        const parts = (
          rgb.length === 3 ? rgb.replace(/./g, "$&$&") : rgb
        ).match(/../g);
        return parts.reduce((value, hex, i) => {
          const channel = parseInt(hex, 16) / 255;
          return (
            value +
            [0.2126, 0.7152, 0.0722][i] *
              (channel <= 0.04045
                ? channel / 12.92
                : ((channel + 0.055) / 1.055) ** 2.4)
          );
        }, 0);
      }
      return [
        ["ink", "canvas"],
        ["copy", "surface"],
        ["accent", "selected"],
        ["muted", "surface"],
        ["error", "negative"],
        ["success", "positive"],
        ["on-solid", "solid"],
      ].map(([fg, bg]) => {
        const a = luminance(fg),
          b = luminance(bg);
        return [fg, (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)];
      });
    });
    for (const [fg, ratio] of ratios)
      expect(ratio, fg).toBeGreaterThanOrEqual(4.5);
  });

test("размещение действий, обложка, поиск и прокрутка", async ({ page }) => {
  const sites = Array.from({ length: 10 }, (_, i) => ({
    name: "Витрина " + i,
    id: "s" + i,
    projectId,
    version: 1,
    spa: false,
    url: origin + "/site/" + i,
    publishedAt: "2026-01-02T00:00:00Z",
    expiresAt: null,
  }));
  await page.route(origin + "/api/v1/projects/" + projectId + "/sites", (r) =>
    r.fulfill({ json: sites }),
  );
  await page.route(origin + "/api/site-access/sandbox", (r) =>
    r.fulfill({
      json: {
        url: origin + "/?__notemora_view=x",
        coverUrl: origin + "/__notemora/content/x/notemora-cover.png",
      },
    }),
  );
  await page.route(origin + "/__notemora/content/x/notemora-cover.png", (r) =>
    r.fulfill({
      path: fileURLToPath(
        new URL("../../apps/web/public/social-card.png", import.meta.url),
      ),
    }),
  );
  await page.goto(origin + "/sites");
  const tree = page.getByRole("navigation", { name: "Папки сайтов" });
  await expect(tree.getByRole("button", { name: "Новая папка" })).toBeVisible();
  await expect(page.locator(".sidebar-footer").getByRole("link")).toHaveCount(
    2,
  );
  await expect(page.locator(".thumb img").first()).toBeVisible();
  await expect(page.locator(".thumb iframe")).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 480 });
  await page.getByText("Опубликовать ZIP", { exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.locator("html")).toHaveCSS("overflow-y", "hidden");
  await expect(page.getByText(/notemora-cover.png/)).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "Доступ агенту", exact: true }).click();
  await page
    .getByRole("searchbox", { name: "Поиск токенов" })
    .fill("Отсутствует");
  await expect(page.getByText("Токены не найдены")).toBeVisible();
  await page.getByRole("link", { name: "Моя работа" }).click();
  const searched = page.waitForRequest(
    (r) => new URL(r.url()).searchParams.get("search") === "Доставка",
  );
  await page
    .getByRole("searchbox", { name: "Поиск в моей работе" })
    .fill("Доставка");
  await searched;
});

for (const theme of ["light", "dark"])
  test(
    "геометрия диалогов на коротком экране и на компьютере · " + theme,
    async ({ page, browserName }) => {
      test.setTimeout(110000);
      await page.addInitScript((value) => {
        if (window === top) localStorage.setItem("notemora.theme", value);
      }, theme);
      await checkDialogs(page, browserName, theme);
    },
  );

async function checkDialogs(page, browserName, theme) {
  const member = {
    id: "colleague",
    name: "Имя".repeat(25),
    email: "user@example.test",
    active: true,
    owner: false,
    state: "active",
    role: "member",
  };
  const group = {
    id: "designers",
    name: "Дизайн",
    role: "guest",
    editable: true,
    memberCount: 1,
    projectCount: 1,
  };
  const site = {
    id: "prototype",
    name: "Прототип".repeat(12),
    projectId,
    version: 1,
    folderId: "folder",
    spa: false,
    url: origin + "/site/1",
    publishedAt: "2026-01-02T00:00:00Z",
    expiresAt: null,
  };
  const base = "/api/v1/projects/" + projectId;
  const review = {
    id: projectId,
    name: "Проверка",
    siteId: site.id,
    siteName: site.name,
    siteUrl: site.url,
    siteVersion: 1,
    startedVersion: 1,
    createdAt: site.publishedAt,
    closedAt: null,
  };
  const data = {
    "/api/users": [
      member,
      { ...member, id: "invited", active: false, state: "invited" },
    ],
    "/api/users/invited/invitation": { activationToken: "fixture" },
    "/api/groups": [group],
    "/api/groups/designers/members": [member],
    ["/api/projects/" + projectId + "/groups"]: [
      group,
      { ...group, id: "other", name: "Маркетинг", role: null },
    ],
    ["/api/projects/" + projectId + "/members"]: [member],
    [base + "/sites"]: [site],
    [base + "/site-folders"]: [
      { id: "folder", parentId: null, name: "Каталог" },
    ],
    [base + "/reviews"]: { items: [review], nextOffset: null },
    [base + "/reviews/" + projectId]: review,
    "/api/site-access/sandbox": {},
  };
  await page.route(origin + "/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/tokens" && route.request().method() === "POST")
      return route.fulfill({ json: { ...token, secret: "fixture" } });
    return path in data
      ? route.fulfill({ json: data[path] })
      : route.fallback();
  });
  const dialog = page.getByRole("dialog");
  const button = (name) => page.getByRole("button", { name, exact: true });
  let index = 0;
  async function check(name) {
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAccessibleName(/.+/);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(
      dialog.getByRole("button", { name: "Закрыть", exact: true }),
    ).toBeVisible();
    index++;
    for (const width of [320, 1366]) {
      await page.setViewportSize({ width, height: width === 320 ? 480 : 820 });
      const result = await dialog.evaluate((d) => {
        const overflow = [...d.querySelectorAll("*")]
          .filter(
            (el) =>
              el.clientHeight > 0 &&
              el.scrollHeight > el.clientHeight + 1 &&
              ["auto", "scroll"].includes(getComputedStyle(el).overflowY) &&
              !el.matches("textarea,input,select"),
          )
          .map((el) => el.className);
        const rect = d.getBoundingClientRect();
        const close = d
          .querySelector(".modal-header button")
          .getBoundingClientRect();
        return {
          x: d.scrollWidth - d.clientWidth,
          overflow,
          inside:
            rect.left >= 0 &&
            rect.top >= 0 &&
            rect.right <= innerWidth &&
            rect.bottom <= innerHeight,
          close: close.width >= 39 && close.height >= 39,
        };
      });
      expect(result, name + " " + width).toEqual({
        x: 0,
        overflow: [],
        inside: true,
        close: true,
      });
      if (process.env.NOTEMORA_SCREENSHOTS && browserName === "chromium")
        await dialog.screenshot({
          path:
            process.env.NOTEMORA_SCREENSHOTS +
            "/dialogs-" +
            theme +
            "/" +
            index +
            "-" +
            width +
            ".png",
        });
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  }
  async function section(path, actions) {
    await page.goto(origin + "/" + path);
    for (const name of actions) {
      await button(name).click({ timeout: 4000 });
      await check(name);
    }
  }
  await section("projects", [
    "Настроить",
    "Удалить проект",
    "Подключить группу",
    "Изменить роль",
    "Отключить",
    "Создать проект",
  ]);
  await section("people", [
    "Добавить участника",
    "Сменить роль",
    "Отозвать доступ",
  ]);
  await section("groups", [
    "Создать группу",
    "Переименовать",
    "Добавить участника",
    "Сменить роль",
    "Убрать",
    "Удалить группу",
  ]);
  await section("accounts", [
    "Пригласить участника",
    "Сменить роль",
    "Новая ссылка",
  ]);
  await section("tokens", ["Выпустить токен"]);
  await button("Выпустить токен").click();
  await dialog.getByLabel("Название", { exact: true }).fill("Тест");
  await dialog.locator('input[name="projects"]').first().check();
  await dialog.getByRole("button", { name: "Выпустить токен" }).click();
  await expect(dialog).toHaveAccessibleName("Сохраните токен");
  await check("Сохраните токен");
  await section("?project=" + projectId + "&review=" + projectId, [
    "Переименовать",
    "Закрыть проверку",
  ]);
  await section("sites", ["Новая папка", "Опубликовать ZIP"]);
  await page
    .locator(".site-folder-select")
    .filter({ hasText: "Каталог" })
    .click();
  for (const [kind, actions] of [
    ["папкой", ["Переименовать", "Переместить папку", "Удалить папку"]],
    [
      "сайтом",
      [
        "Обновить версию",
        "Открыть публичный доступ",
        "Изменить срок",
        "Переместить сайт",
        "Назначить владельца",
        "Снять с публикации",
      ],
    ],
  ]) {
    for (const name of actions) {
      await page
        .getByRole("button", { name: new RegExp("Действия с " + kind) })
        .click();
      await page
        .locator(".site-menu-options")
        .getByRole("button", { name, exact: true })
        .click();
      await check(name);
    }
  }
  data[base + "/sites"] = [
    { ...site, publicUrl: origin + "/?__notemora_view=fixture" },
  ];
  await page.reload();
  await page.getByRole("button", { name: /Действия с сайтом/ }).click();
  await button("Отключить публичную ссылку").click();
  await check("Отключить публичную ссылку");
  expect(index).toBe(34);
}

for (const covers of [false, true]) {
  test(
    "бюджет десяти карточек " + (covers ? "с обложками" : "без обложек"),
    async ({ page, browserName }) => {
      await page.setViewportSize({ width: 1800, height: 2000 });
      const measure = browserName === "chromium" && process.env.NOTEMORA_BENCH;
      const cdp = measure ? await page.context().newCDPSession(page) : null;
      if (cdp)
        await page.addInitScript(() => {
          if (top === window)
            new PerformanceObserver((entries) => {
              window.galleryPaint = entries.getEntries().at(-1)?.startTime;
            }).observe({ type: "largest-contentful-paint", buffered: true });
        });
      const sites = Array.from({ length: 10 }, (_, i) => ({
        id: "site" + i,
        projectId,
        name: "Прототип " + i,
        version: 1,
        spa: false,
        publishedAt: "2026-01-02T00:00:00Z",
        expiresAt: null,
        url: origin + "/sites/site" + i,
        coverPath: covers ? "notemora-cover.png" : null,
      }));
      let sessions = 0,
        bytes = 0,
        documents = 0;
      await page.route(
        origin + "/api/v1/projects/" + projectId + "/sites",
        (r) => r.fulfill({ json: sites }),
      );
      await page.route(origin + "/api/site-access/sandbox", (r) => {
        sessions++;
        const id = r.request().postDataJSON().siteId;
        return r.fulfill({
          json: {
            url: origin + "/preview?__notemora_view=" + id,
            coverUrl: covers
              ? origin + "/__notemora/content/" + id + "/notemora-cover.png"
              : undefined,
          },
        });
      });
      const photo = await (
        await import("node:fs/promises")
      ).readFile(
        new URL("../../apps/web/public/social-card.png", import.meta.url),
      );
      await page.route(
        origin + "/api/v1/projects/" + projectId + "/sites/*/thumbnail?**",
        (r) => {
          bytes += photo.length;
          return r.fulfill({ body: photo, contentType: "image/png" });
        },
      );
      await page.route(origin + "/preview?**", (r) => {
        const body =
          "<script>window.payload=new Array(200000).fill(123)</script>" +
          "<div>test</div>".repeat(1000) +
          " ".repeat(512000);
        bytes += Buffer.byteLength(body);
        documents++;
        return r.fulfill({ body, contentType: "text/html" });
      });
      await page.goto(origin + "/sites?project=" + projectId);
      await expect(page.locator(".site-row")).toHaveCount(10);
      if (covers) await expect(page.locator(".thumb img")).toHaveCount(10);
      if (cdp) {
        await page.waitForTimeout(1400);
        const heap = await cdp.send("Runtime.getHeapUsage");
        console.log(
          "GALLERY",
          JSON.stringify({
            covers,
            bytes,
            documents,
            sessions,
            heap: heap.usedSize,
            lcp: await page.evaluate(() => window.galleryPaint),
          }),
        );
      }
      if (!covers) {
        await expect(page.locator(".thumb iframe")).toHaveCount(0, {
          timeout: 1000,
        });
        const preview = page.getByRole("button", { name: /Показать превью/ });
        await expect(preview).toHaveCount(10);
        expect(sessions).toBe(0);
        await preview.first().click();
        await expect(page.locator(".thumb iframe")).toHaveCount(1);
        await preview.last().click();
        await expect(page.locator(".thumb iframe")).toHaveAttribute(
          "src",
          /site9$/,
        );
        expect(sessions).toBe(2);
      } else {
        await expect(page.locator(".thumb iframe")).toHaveCount(0);
        expect(documents).toBe(0);
      }
    },
  );
}

test("проверки сайта возвращаются на предыдущую страницу и сбрасывают историю в архиве", async ({
  page,
}) => {
  const review = {
    id: projectId,
    siteId: projectId,
    siteName: "Сайт",
    siteUrl: null,
    siteVersion: 2,
    startedVersion: 1,
    createdAt: "2026-01-02T10:00:00Z",
    closedAt: null,
  };
  await page.route(origin + "/api/v1/projects/*/reviews?**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    const offset = Number(params.get("offset"));
    const archive = params.get("archived") === "true";
    return route.fulfill({
      json: {
        items: [
          { ...review, name: (archive ? "Архив " : "Проверка ") + offset },
        ],
        nextOffset: offset === 0 ? 10 : offset === 10 ? 22 : null,
      },
    });
  });
  await page.goto(origin + "/?source=site");
  const panel = page.getByRole("region", { name: "Проверки сайта" });
  for (const [name, index] of [
    ["Далее", 10],
    ["Далее", 22],
    ["Назад", 10],
  ]) {
    await panel.getByRole("button", { name }).click();
    await expect(
      panel.getByRole("option", { name: "Проверка " + index }),
    ).toHaveCount(1);
  }
  await panel.getByLabel("Состояние проверок").selectOption("archive");
  await expect(panel.getByRole("option", { name: "Архив 0" })).toHaveCount(1);
  await expect(panel.getByRole("button", { name: "Назад" })).toHaveCount(0);
});

test("фоновое обновление моей работы сохраняет список и объединяет повторные события фокуса", async ({
  page,
}) => {
  const gate = Promise.withResolvers();
  let requests = 0;
  await page.route(origin + "/api/notifications/work?**", async (route) => {
    const index = ++requests;
    if (index > 1) await gate.promise;
    await route.fulfill({
      json: {
        items: [
          {
            ...workItem,
            title: index === 1 ? "Цена" : "Цена после обновления",
          },
        ],
        nextOffset: null,
      },
    });
  });
  await page.goto(origin + "/my-work");
  const previous = page.getByRole("link", { name: "Цена", exact: true });
  await expect(previous).toBeVisible();
  try {
    const pending = page.waitForRequest((request) =>
      request.url().includes("/notifications/work?"),
    );
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await pending;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(previous).toBeVisible();
  } finally {
    gate.resolve();
  }
  await expect(
    page.getByRole("link", { name: "Цена после обновления" }),
  ).toBeVisible();
  expect(requests).toBe(2);
});

test("квоты сайта и подтверждение сокращения истории проекта", async ({
  page,
}) => {
  const quota = {
    maxSites: 10,
    maxArchiveMiB: 40,
    maxExpandedMiB: 80,
    maxFileMiB: 12,
    maxEntries: 1024,
    maxStorageMiB: 2048,
    maxVersions: 0,
    versionDays: 30,
    activeSites: 2,
    usedBytes: 4194304,
  };
  let saved;
  await page.route(
    origin + "/api/v1/projects/" + projectId + "/site-quotas**",
    (route) => {
      if (route.request().method() === "PUT") {
        if (!route.request().url().includes("allowPrune=true"))
          return route.fulfill({
            status: 409,
            headers: { "X-Notemora-Prune": "2" },
            json: { detail: "Вы потеряете 2 версии." },
          });
        saved = route.request().postDataJSON();
      }
      return route.fulfill({ json: { ...quota, ...saved } });
    },
  );
  await page.setViewportSize({ width: 360, height: 720 });
  await page.goto(origin + "/projects?project=" + projectId);
  await page
    .getByRole("button", { name: "Настроить квоты" })
    .click({ timeout: 3000 });
  const modal = page.getByRole("dialog", { name: "Квоты и версии" });
  await expect(modal.getByLabel("ZIP, МиБ", { exact: true })).toHaveValue("40");
  await modal.getByLabel("Версий на сайт").fill("3");
  await modal.getByLabel("Хранить бессрочно").check();
  await modal.getByRole("button", { name: "Сохранить" }).click();
  await expect(modal.getByRole("alert")).toContainText("2 версии");
  expect(saved).toBeUndefined();
  expect(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  await modal.getByRole("button", { name: "Удалить и сохранить" }).click();
  await expect(modal).toHaveCount(0);
  expect(saved).toMatchObject({ maxVersions: 3, versionDays: 0 });
  expect(saved).not.toHaveProperty("usedBytes");
});
