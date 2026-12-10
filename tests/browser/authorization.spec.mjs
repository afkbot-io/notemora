import { expect, test } from "@playwright/test";
import { openWidget, origin, service } from "./widget-fixture.mjs";

test("signs in and reopens comments on the original URL in the same tab", async ({
  page,
  context,
}) => {
  const pageUrl = `${origin}/checkout?stage=choose%20delivery#shipping`;
  const { panel } = await openWidget(page, context, {
    signIn: false,
    cabinet: true,
    pageUrl,
  });

  await panel.getByRole("button", { name: "Войти", exact: true }).click();
  await expect(page).toHaveURL(
    (url) => url.origin === service && url.pathname === "/authorize",
  );
  expect(context.pages()).toEqual([page]);

  await page.getByLabel("Email").fill("designer@example.test");
  await page.getByLabel("Пароль", { exact: true }).fill("synthetic-password");
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await page.getByRole("button", { name: "Продолжить как Дизайнер" }).click();

  await expect(page).toHaveURL(pageUrl);
  await expect(panel.getByRole("button", { name: "Выйти" })).toBeVisible();
  expect(context.pages()).toEqual([page]);
});

test("signs in from an embedded widget through the popup", async ({
  page,
  context,
}) => {
  const { panel } = await openWidget(page, context, {
    embedded: true,
    signIn: false,
  });
  const opened = page.waitForEvent("popup");
  await panel.getByRole("button", { name: "Войти", exact: true }).click();
  const popup = await opened;
  await expect(panel.getByRole("button", { name: "Выйти" })).toBeVisible();
  await expect.poll(() => popup.isClosed()).toBe(true);
  await expect(page).toHaveURL(`${origin}/frame-host`);
});

test("rejects an authorization callback without a matching attempt", async ({
  page,
  context,
}) => {
  const { panel } = await openWidget(page, context, { signIn: false });
  const exchanges = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/auth/exchange")
      exchanges.push(request);
  });

  const pageUrl = `${origin}/checkout?stage=choose%20delivery`;
  await page.goto(
    `${pageUrl}&__notemora_auth=${"A".repeat(32)}.synthetic-code`,
  );
  await expect(
    panel.getByText("Не удалось подтвердить вход. Войдите ещё раз."),
  ).toBeVisible();
  await expect(page).toHaveURL(pageUrl);
  expect(exchanges).toHaveLength(0);
});

test("показывает один способ входа и сохраняет возврат к виджету", async ({
  page,
  context,
}) => {
  const { panel } = await openWidget(page, context, {
    signIn: false,
    cabinet: true,
    keycloakEnabled: true,
  });
  await panel.getByRole("button", { name: "Войти", exact: true }).click();
  const button = page.getByRole("button", { name: "Войти через Keycloak" });
  await expect(button).toBeVisible();
  await expect(page.getByLabel("Пароль", { exact: true })).toHaveCount(0);
  const target = new URL(page.url());
  const request = page.waitForRequest(
    (value) => new URL(value.url()).pathname === "/api/auth/keycloak/login",
  );
  await page.route(service + "/api/auth/keycloak/login?*", (route) =>
    route.fulfill({ status: 204 }),
  );
  await button.click();
  const url = new URL((await request).url());
  expect(url.searchParams.get("returnTo")).toBe(
    target.pathname + target.search + target.hash,
  );
});
