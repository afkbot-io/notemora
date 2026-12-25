/** Измеряет начальные скрипты и предзагрузки кабинета без отложенных страниц. */
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { strict as assert } from "node:assert";
const dist = new URL("../apps/web/dist/", import.meta.url);
const html = readFileSync(new URL("index.html", dist), "utf8");
const paths = new Set(
  Array.from(
    html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.js)"/g),
    (match) => match[1],
  ),
);
assert(paths.size, "В сборке не найден входной скрипт");
const bytes = [...paths].reduce(
  (sum, path) => sum + gzipSync(readFileSync(new URL(path, dist))).length,
  0,
);
console.log("Начальные скрипты кабинета, gzip, байт", bytes);
assert(
  bytes <= 96 * 1024,
  "Превышен ориентир начальной загрузки в 96 КиБ gzip",
);
