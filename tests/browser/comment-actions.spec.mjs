import { expect, test } from "@playwright/test";
import { openCabinet, openWidget } from "./widget-fixture.mjs";

for (const surface of ["виджет", "кабинет"]) {
  test(`общие отметки и прямой ответ: ${surface}`, async ({
    page,
    context,
    browserName,
  }) => {
    const panel =
      surface === "виджет"
        ? (
            await openWidget(page, context, {
              existing: true,
              twoComments: true,
              screenshots: true,
            })
          ).panel
        : await openCabinet(page, context);
    if (surface === "виджет") await panel.locator(".row").click();

    const first = panel
      .getByRole("article")
      .filter({ hasText: "Проверить отступы" });
    const fixed = first.getByRole("button", { name: "Исправлено" });
    const confirmed = first.getByRole("button", { name: "Подтверждено" });
    await expect(confirmed).toBeDisabled();
    await fixed.focus();
    await page.keyboard.press("Enter");
    await expect(fixed).toHaveAttribute("aria-pressed", "true");
    await expect(fixed).toBeFocused();
    if (browserName === "webkit") await confirmed.focus();
    else await page.keyboard.press("Tab");
    await expect(confirmed).toBeFocused();
    await page.keyboard.press("Space");
    await expect(confirmed).toHaveAttribute("aria-pressed", "true");
    await expect(confirmed).toBeFocused();
    await fixed.click();
    await expect(fixed).toHaveAttribute("aria-pressed", "false");
    await expect(confirmed).toHaveAttribute("aria-pressed", "false");

    const unsent = "Черновик обсуждения";
    const general = panel.getByRole("textbox", {
      name: surface === "виджет" ? "Ответить" : "Ответить в обсуждении",
      exact: true,
    });
    const hint = panel.getByText(
      surface === "виджет"
        ? "Снимок страницы будет прикреплён."
        : "Добавить снимок",
      { exact: true },
    );
    await expect(hint).toBeVisible();
    await general.fill(unsent);
    await first.getByRole("button", { name: "Ответить", exact: true }).click();
    const input = panel.getByRole("textbox", { name: /Ответ на комментарий/ });
    await expect(hint).toHaveCount(0);
    const files = [];
    page.on("request", (request) => {
      if (request.url().includes("/attachments")) files.push(request.url());
    });
    await expect(input).toHaveValue("");
    await input.fill("Проверил, теперь одинаково");
    await panel
      .getByRole("button", {
        name: surface === "виджет" ? "Отправить" : "Отправить ответ",
        exact: true,
      })
      .click();

    const articles = panel.getByRole("article");
    await expect(articles).toHaveCount(3);
    await expect(articles.nth(1)).toContainText("Проверил, теперь одинаково");
    await expect(
      articles.nth(1).getByRole("button", { name: "Ответить", exact: true }),
    ).toHaveCount(0);
    await expect(articles.nth(2)).toContainText("Проверить подпись кнопки");
    await expect(general).toHaveValue(unsent);
    await expect(hint).toBeVisible();
    await expect(articles.nth(1).locator("img")).toHaveCount(0);
    expect(files).toEqual([]);
  });
}

for (const surface of ["виджет", "кабинет"]) {
  test(`гость видит статус и может ответить: ${surface}`, async ({
    page,
    context,
  }) => {
    const panel =
      surface === "виджет"
        ? (await openWidget(page, context, { existing: true, guest: true }))
            .panel
        : await openCabinet(page, context, { guest: true });
    if (surface === "виджет") await panel.locator(".row").click();

    const comment = panel
      .getByRole("article")
      .filter({ hasText: "Проверить отступы" });
    await expect(
      comment.getByText("Подтверждено", { exact: true }),
    ).toBeVisible();
    await expect(
      comment.getByRole("button", { name: /Исправлено|Подтверждено/ }),
    ).toHaveCount(0);
    await expect(
      comment.getByRole("button", { name: "Ответить", exact: true }),
    ).toBeEnabled();
  });
}

test("после ошибки ответа во время обновления можно повторно загрузить обсуждения", async ({
  page,
  context,
}) => {
  const panel = await openCabinet(page, context);
  const draft = panel.getByRole("textbox", { name: "Ответить в обсуждении" });
  await draft.fill("Сохранить после ошибки");
  const refresh = page.getByRole("button", { name: "Обновить", exact: true });
  const gate = Promise.withResolvers();
  await page.route("**/threads?**", async (route) => {
    await gate.promise;
    await route.fallback();
  });
  await page.route("**/comments", (route) =>
    route.fulfill({
      status: 503,
      json: { detail: "Не удалось сохранить ответ" },
    }),
  );
  try {
    await refresh.click();
    await expect(
      page.getByRole("button", { name: "Загрузка…", exact: true }),
    ).toBeVisible();
    await panel.getByRole("button", { name: "Отправить ответ" }).click();
    await expect(page.getByText("Не удалось сохранить ответ")).toBeVisible();
    await expect(draft).toHaveValue("Сохранить после ошибки");
    await expect(refresh).toBeEnabled();
  } finally {
    gate.resolve();
  }
  await refresh.click();
  await expect(refresh).toBeEnabled();
  await expect(draft).toHaveValue("Сохранить после ошибки");
});
