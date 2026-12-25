/** Заполняет только локальную тестовую форму и перехватывает возврат в TestClient. */
import { chromium } from "@playwright/test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const { password, url } = JSON.parse(readFileSync(0, "utf8"));
const provider = new URL(url);
assert.equal(provider.hostname, "127.0.0.1");
const browser = await chromium.launch();
const page = await browser.newPage();
try {
  page.setDefaultTimeout(12000);
  const target = "http://testserver/api/auth/keycloak/callback";
  await page.route("**/*", (route) => {
    const u = new URL(route.request().url());
    if (u.origin === provider.origin) return route.continue();
    if (u.origin + u.pathname === target)
      return route.fulfill({ body: "ok", contentType: "text/plain" });
    return route.abort();
  });
  await page.goto(url);
  await page.locator("#username").fill("fixture");
  await page.locator("#password").fill(password);
  const [callback] = await Promise.all([
    page.waitForRequest((r) => r.url().startsWith(target + "?")),
    page.locator("#kc-login").click(),
  ]);
  process.stdout.write(callback.url());
} catch {
  process.exitCode = 1;
} finally {
  await browser.close();
}
