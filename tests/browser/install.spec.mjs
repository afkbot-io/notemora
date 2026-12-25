import { test, expect } from "@playwright/test";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { once } from "node:events";
import { extname } from "node:path";

test("установка приложения и отсутствие приватных страниц в кеше", async ({
  page,
  context,
  browserName,
}) => {
  const types = {
    ".js": "application/javascript",
    ".css": "text/css",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".webmanifest": "application/manifest+json",
    ".html": "text/html",
  };
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, "http://localhost").pathname;
    const asset = path === "/" || path === "/my-work" ? "/index.html" : path;
    if (!Object.hasOwn(types, extname(asset))) return res.writeHead(401).end();
    try {
      const contents = await readFile(
        new URL("../../apps/web/dist" + asset, import.meta.url),
      );
      res
        .writeHead(200, { "content-type": types[extname(asset)] })
        .end(contents);
    } catch {
      res.writeHead(404).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const origin = "http://127.0.0.1:" + server.address().port;
    await page.goto(origin);
    const scope = await page.evaluate(
      async () => (await navigator.serviceWorker.ready).scope,
    );
    expect(scope).toBe(origin + "/");
    if (browserName === "chromium") {
      const devtools = await context.newCDPSession(page);
      const { installabilityErrors } = await devtools.send(
        "Page.getInstallabilityErrors",
      );
      expect(installabilityErrors).toEqual([]);
    }
    await page.reload();
    expect(await page.evaluate(() => caches.keys())).toEqual([]);
    await context.setOffline(true);
    await page.goto(origin + "/my-work");
    await expect(
      page.getByRole("heading", { name: "Нет подключения" }),
    ).toBeVisible();
  } finally {
    await context.setOffline(false);
    server.closeAllConnections();
    server.close();
  }
});
