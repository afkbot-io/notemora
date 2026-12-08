import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";

const origin = "https://review.example.test";
const siteId = "11111111-2222-4333-8444-555555555555";
const pagePath = `/sites/${siteId}/guide?mode=demo#intro`;
const frameUrl = `${origin}/guide?mode=demo&__notemora_view=fixture#intro`;

async function mockSite(context, denied = false) {
  await context.route(`${origin}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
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
      expect(route.request().postDataJSON()).toEqual({
        siteId,
        target: "/guide?mode=demo#intro",
      });
      return route.fulfill(
        denied
          ? { status: 404, json: { detail: "Проект недоступен" } }
          : { json: { name: "Сайт проекта", url: frameUrl } },
      );
    }
    if (path === "/guide")
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: `<!doctype html><meta charset="utf-8"><h1>Руководство</h1><script>
          parent.postMessage({type:"notemora:site-route",path:"/guide?mode=demo#intro"},"${origin}");
        </script>`,
      });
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
