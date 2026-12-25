import test from "node:test";
import assert from "node:assert/strict";
import { explain, validBlocks } from "../../apps/web/src/change-summary.ts";
import { highlight } from "../../apps/web/src/page-comparison.ts";

globalThis.ImageData = class {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.data = new Uint8ClampedArray(width * height * 4);
  }
};

function image(rows) {
  const frame = new ImageData(96, rows.length);
  rows.forEach((value, y) => {
    for (let x = 0; x < 96; x++) {
      const v = value === 0 ? 255 : (x * value + value * 13) % 251;
      frame.data.set([v, v, v, 255], (y * 96 + x) * 4);
    }
  });
  return frame;
}
const block = (n, start = 1) => Array.from({ length: n }, (_, i) => i + start);
const gap = (n) => Array(n).fill(0);
const head = block(20),
  body = block(140, 32),
  tail = block(40, 190);
const changed = block(9, 230);
const base = [...head, ...body, ...tail];
const cases = [
  ["одинаковые страницы", base, base, 0],
  ["вырос заголовок", base, [...head, ...changed, ...body, ...tail], 1],
  [
    "удалена полоса над текстом",
    [...head, ...changed, ...body, ...tail],
    base,
    1,
  ],
  ["вставка пустого отступа", base, [...head, ...gap(18), ...body, ...tail], 1],
  ["сократился отступ", [...head, ...gap(24), ...body, ...tail], base, 1],
  ["добавление в начало", base, [...changed, ...base], 1],
  ["удаление в начале", [...changed, ...base], base, 1],
  ["подвал добавлен", base, [...base, ...tail], 1],
  ["подвал удалён", [...base, ...tail], base, 1],
  [
    "изменение цвета после сдвига",
    base,
    [
      ...head,
      ...changed,
      ...body.slice(0, 95),
      ...changed,
      ...body.slice(104),
      ...tail,
    ],
    2,
  ],
  [
    "два независимых сдвига",
    base,
    [...head, ...changed, ...body, ...changed, ...tail],
    2,
  ],
  [
    "новая строка и перенос разной высоты",
    base,
    [...block(29, 200), ...body, ...tail],
    1,
  ],
];
for (const [name, left, right, count] of cases) {
  test(name, () => {
    const { regions } = highlight(image(left), image(right));
    assert.equal(regions.length, count);
    for (const area of regions)
      assert.ok(area.bottom - area.top <= 48, JSON.stringify(area));
  });
}

const area = { left: 0, right: 100, top: 0, bottom: 40 };
const sample = {
  key: "id:title",
  kind: "Заголовок",
  top: 0,
  left: 0,
  width: 100,
  height: 40,
  size: 16,
  weight: 400,
  color: "blue",
  background: "white",
  padding: "0",
  margin: "0",
  radius: "0",
  align: "left",
};
for (const [field, value, detail] of [
  ["size", 18, "Текст стал крупнее"],
  ["weight", 600, "Шрифт стал жирнее"],
  ["color", "red", "Изменился цвет текста"],
  ["background", "red", "Изменился фон"],
  ["padding", "10px", "Изменились отступы"],
  ["align", "center", "Изменилось выравнивание"],
  ["radius", "6px", "Изменилось скругление углов"],
  ["width", 150, "Блок стал шире"],
  ["height", 80, "Блок стал выше"],
]) {
  test(detail, () =>
    assert.equal(
      explain(area, [sample], [{ ...sample, [field]: value }]).summary,
      detail + ".",
    ),
  );
}
test("В общей рамке выбирается блок под указателем", () => {
  const child = { ...sample, key: "id:action", left: 70, width: 30 };
  assert.equal(
    explain(area, [sample], [sample, child], { x: 80, y: 8 }).key,
    child.key,
  );
  assert.equal(explain(area, [sample], [sample, child]).key, sample.key);
  assert.equal(
    explain({ ...area, removed: true }, [sample], [sample]).key,
    undefined,
  );
  assert.deepEqual(
    validBlocks([null, {}, sample, { ...sample, width: Infinity }]),
    [sample],
  );
});
