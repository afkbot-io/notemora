import { readFile, readdir } from "node:fs/promises";
import { chromium } from "playwright-core";
import { PNG } from "pngjs";
import { highlight } from "../apps/web/src/page-comparison.ts";
import { explain, validBlocks } from "../apps/web/src/change-summary.ts";

const origin = "https://preview.invalid";
const prefix = "/__notemora/inspect/";
const policy = [
  "sandbox allow-scripts",
  "default-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "script-src " + origin + " 'unsafe-inline'",
  "style-src " + origin + " 'unsafe-inline'",
  "img-src " + origin + " data: blob:",
  "font-src " + origin + " data:",
  "connect-src " + origin,
].join("; ");
const sdk = new Map();
const dir = process.env.REVIEW_INSPECT_SDK;
for (const name of await readdir(dir)) {
  if (name.endsWith(".js"))
    sdk.set(prefix + name, await readFile(dir + "/" + name));
}
function handler(source) {
  let initial = true;
  return async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (url.origin !== origin || req.method() !== "GET") return route.abort();
    let path;
    try {
      path = decodeURIComponent(url.pathname);
    } catch {
      return route.abort();
    }
    const headers = {
      "access-control-allow-origin": "*",
      "content-security-policy": policy,
    };
    if (req.isNavigationRequest()) {
      if (!initial) return route.abort();
      initial = false;
      return route.fulfill({
        headers,
        contentType: "text/html; charset=utf-8",
        body: await readFile(source.document),
      });
    }
    if (sdk.has(path))
      return route.fulfill({
        headers,
        contentType: "text/javascript",
        body: sdk.get(path),
      });
    const asset = Object.hasOwn(source.files, path) ? source.files[path] : null;
    if (!asset) return route.abort();
    return route.fulfill({
      headers,
      contentType: asset.type,
      body: await readFile(asset.file),
    });
  };
}
async function inspect(browser, source, options) {
  const context = await browser.newContext({
    viewport: options.viewport,
    serviceWorkers: "block",
    acceptDownloads: false,
    reducedMotion: "reduce",
  });
  try {
    await context.routeWebSocket("**/*", (ws) => ws.close());
    await context.route("**/*", handler(source));
    const page = await context.newPage();
    context.on("page", (other) => void other.close());
    await page.goto(origin + source.target, { timeout: 5000 });
    await page.waitForFunction(
      () => document.documentElement.dataset.notemoraReady !== "false",
      undefined,
      { timeout: 4000 },
    );
    const blocks = await page.evaluate(
      async (url) => {
        const { inspectElements } = await import(url);
        await document.fonts.ready;
        await new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        );
        return inspectElements();
      },
      origin + prefix + "review.js",
    );
    if (!Array.isArray(blocks) || blocks.length > 600)
      throw Error("Список элементов недоступен");
    if (!options.image && options.pages.length === 1) return { blocks };
    const height = await page.evaluate(() =>
      Math.max(innerHeight, document.documentElement.scrollHeight),
    );
    const width = options.viewport.width;
    if (
      !Number.isSafeInteger(height) ||
      height <= 0 ||
      height * width > 12000000
    )
      throw Error("Размер страницы");
    const png = await page.screenshot({
      clip: { x: 0, y: 0, width, height },
      fullPage: true,
      animations: "disabled",
      mask: [
        page.locator(
          "input,textarea,select,[contenteditable],[data-review-private],iframe,video,object,embed,[data-review-widget]",
        ),
      ],
      maskColor: "#eee",
      timeout: 4000,
    });
    return { blocks, png };
  } finally {
    await context.close();
  }
}
function changes([a, b]) {
  const first = PNG.sync.read(a.png),
    second = PNG.sync.read(b.png);
  if (first.width !== second.width) throw Error("Ширина страниц");
  const { regions } = highlight(
    first,
    second,
    (width, height) => new PNG({ width, height }),
  );
  const before = validBlocks(a.blocks),
    after = validBlocks(b.blocks);
  return {
    changes: regions.map((area) => {
      const detail = explain(area, before, after);
      return { ...detail, key: detail.key ?? "html", area };
    }),
  };
}
let input = "";
for await (const chunk of process.stdin.setEncoding("utf8")) input += chunk;
const options = JSON.parse(input);
const browser = await chromium.launch({
  executablePath: process.env.REVIEW_INSPECT_BROWSER,
  chromiumSandbox: true,
  env: { HOME: process.env.HOME, PATH: process.env.PATH },
  args: [
    "--disable-background-networking",
    "--disable-extensions",
    "--disable-quic",
    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    "--host-resolver-rules=MAP * ~NOTFOUND",
  ],
});
// Закрываем браузер и его дочерние процессы до внешнего тайм-аута API.
const timer = setTimeout(() => void browser.close(), 11000);
try {
  const pages = [];
  for (const source of options.pages)
    pages.push(await inspect(browser, source, options));
  const result =
    pages.length === 2
      ? changes(pages)
      : { blocks: pages[0].blocks, image: pages[0].png?.toString("base64") };
  process.stdout.write(JSON.stringify(result));
} finally {
  clearTimeout(timer);
  await browser.close();
}
