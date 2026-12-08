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
    page.getByRole("heading", { name: "Токены", exact: true }),
  ).toBeVisible();
  const guide = page.getByRole("link", { name: "Инструкция для агента" });
  await expect(guide).toHaveAttribute("href", "/agents.md");
  await page.getByRole("button", { name: "Копировать ссылку" }).click();
  await expect(page.getByText("Скопировано", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.copiedText)).toBe(
    `${origin}/agents.md`,
  );
  await expect(
    page.getByRole("link", { name: "Скачать SKILL.md" }),
  ).toHaveAttribute("href", "/skills/notemora/SKILL.md");
  const adapter = page.getByRole("link", { name: "Скачать review-mcp.py" });
  await expect(adapter).toHaveAttribute("href", "/api/mcp/review-mcp.py");
  await expect(adapter).toHaveAttribute("download", "review-mcp.py");
  await page.getByText("Показать настройки", { exact: true }).click();
  const config = page.locator("pre");
  await expect(config).toContainText('env_vars = ["REVIEW_TOKEN"]');
  await expect(config).toContainText(`${origin}/api/mcp/review-mcp.py`);
  await expect(config).not.toContainText("--directory");
  await page.getByRole("button", { name: "Копировать конфиг" }).click();
  expect(await page.evaluate(() => window.copiedText)).toBe(
    await config.textContent(),
  );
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

test("выбор клиента подставляет подходящий конфиг и способ передачи токена", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 850 });
  await page.goto(`${origin}/tokens`);
  const picker = page.getByRole("combobox", {
    name: "MCP-клиент",
    exact: true,
  });
  await expect(picker).toHaveValue("codex");
  await page.getByText("Показать настройки", { exact: true }).click();
  await expect(
    page.getByRole("link", { name: "Исходный код" }),
  ).toHaveAttribute("href", "https://github.com/afkbot-io/notemora");
  const config = page.locator("pre");
  const readConfig = async () => JSON.parse(await config.textContent());

  await picker.selectOption("claude-code");
  await expect(page.getByText(".mcp.json", { exact: true })).toBeVisible();
  expect((await readConfig()).mcpServers.notemora).toMatchObject({
    type: "stdio",
    command: "uv",
    args: [
      "run",
      "--no-project",
      "--script",
      `${origin}/api/mcp/review-mcp.py`,
    ],
    env: { REVIEW_SERVICE_URL: origin, REVIEW_TOKEN: "${REVIEW_TOKEN}" },
  });
  await expect(
    page.getByText(".claude/skills/notemora/SKILL.md", { exact: true }),
  ).toBeVisible();

  await picker.selectOption("claude-desktop");
  const desktop = (await readConfig()).mcpServers.notemora;
  expect(desktop.command).toBe("/bin/sh");
  expect(desktop.env).toEqual({ REVIEW_SERVICE_URL: origin });
  expect(desktop.args).toContain("Notemora MCP (notemora.example.test)");

  await picker.selectOption("cursor");
  expect((await readConfig()).mcpServers.notemora.env.REVIEW_TOKEN).toBe(
    "${env:REVIEW_TOKEN}",
  );

  await picker.selectOption("vscode");
  expect((await readConfig()).mcpServers.notemora.env.REVIEW_TOKEN).toBe(
    "${REVIEW_TOKEN}",
  );

  await picker.selectOption("other");
  expect(await readConfig()).toMatchObject({
    command: "uv",
    transport: "stdio",
  });

  await picker.selectOption("cloud");
  await expect(config).toContainText(origin + "/api/projects");
  await expect(page.getByText("claude.ai", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Копировать команду" }),
  ).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    320,
  );
});
