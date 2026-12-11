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
    };
    if (path in responses) return route.fulfill({ json: responses[path] });
    const asset =
      path.startsWith("/assets/") || path.endsWith(".md")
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
  await page.goto(`${origin}/projects`);
  await page.getByRole("button", { name: "Удалить проект" }).click();
  const confirm = page.getByRole("dialog", { name: "Удалить проект" });
  await expect(confirm.getByText(/сайты и обсуждения/i)).toBeVisible();
  expect(deleted).toBe(false);
  await confirm.getByRole("button", { name: "Удалить проект" }).click();
  await expect(
    page.getByRole("heading", { name: "Нет проектов" }),
  ).toBeVisible();
  expect(deleted).toBe(true);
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
  await page
    .getByRole("combobox", { name: "Фильтр по ответственному" })
    .selectOption(alex.id);
  await expect(page).toHaveURL(new RegExp(`assignee=${alex.id}`));
  await page.reload();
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
  await page.getByText("Проекты", { exact: true }).click();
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
  await projectCard.getByRole("button", { name: "Сайты" }).click();
  await expect(
    page.getByRole("heading", { name: "Сайты", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Проект")).toHaveValue(projectId);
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
  await page.getByRole("link", { name: "Проекты", exact: true }).click();
  await expect(page.getByRole("button", { name: "Настроить" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Создать проект" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Участники" }).click();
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
  await page.getByRole("button", { name: "Участники" }).click();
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
  await page.getByRole("link", { name: "Участники", exact: true }).click();
  await expect(
    page.getByText("Второй участник", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Первый участник", { exact: true })).toHaveCount(
    0,
  );
  await page.getByRole("link", { name: "Уведомления", exact: true }).click();
  await expect(page.getByText("Уведомлений пока нет")).toBeVisible();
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
  await page.getByRole("link", { name: "Проекты", exact: true }).click();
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
          ? { threads: [older, linked], nextCursor: null }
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
});
