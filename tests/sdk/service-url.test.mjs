import { test } from "node:test";
import assert from "node:assert/strict";
import { initReview } from "../../packages/sdk/dist/review.js";

test("SDK отклоняет учётные данные, пути и параметры до обращения к DOM", () => {
  for (const serviceUrl of [
    "https://user@example.test",
    "https://:fixture@example.test",
    "https://example.test/api",
    "https://example.test/?project=demo",
    "https://example.test/#fragment",
    "http://example.test",
  ]) {
    assert.throws(
      () => initReview({ serviceUrl, projectId: "test", surface: "app" }),
      /HTTPS origin/,
      serviceUrl,
    );
  }
});
