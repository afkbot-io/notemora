import type { ChangeArea } from "./page-comparison.ts";

export type Block = {
  key: string;
  kind: string;
  left: number;
  top: number;
  width: number;
  height: number;
  size: number;
  weight: number;
  color: string;
  background: string;
  padding: string;
  margin: string;
  radius: string;
  align: string;
};

/** Не используем произвольные подписи из сообщения iframe в описании изменения. */
export function validBlocks(data: unknown): Block[] {
  if (!Array.isArray(data)) return [];
  return data
    .slice(0, 600)
    .filter(
      (item): item is Block =>
        !!item &&
        typeof item === "object" &&
        ["left", "top", "width", "height", "size", "weight"].every((k) =>
          Number.isFinite(item[k]),
        ) &&
        [
          "key",
          "kind",
          "color",
          "background",
          "padding",
          "margin",
          "radius",
          "align",
        ].every((k) => typeof item[k] === "string" && item[k].length <= 1500),
    );
}
function describe(old: Block, block: Block) {
  const facts: string[] = [];
  if (old.size !== block.size)
    facts.push(
      block.size > old.size ? "Текст стал крупнее" : "Текст стал мельче",
    );
  if (old.weight !== block.weight)
    facts.push(
      block.weight > old.weight ? "Шрифт стал жирнее" : "Шрифт стал тоньше",
    );
  if (old.color !== block.color) facts.push("Изменился цвет текста");
  if (old.background !== block.background) facts.push("Изменился фон");
  if (old.padding !== block.padding || old.margin !== block.margin)
    facts.push("Изменились отступы");
  if (old.align !== block.align) facts.push("Изменилось выравнивание");
  if (old.radius !== block.radius) facts.push("Изменилось скругление углов");
  if (!facts.length && Math.abs(old.width - block.width) > 2)
    facts.push(block.width > old.width ? "Блок стал шире" : "Блок стал уже");
  if (!facts.length && Math.abs(old.height - block.height) > 2)
    facts.push(block.height > old.height ? "Блок стал выше" : "Блок стал ниже");
  return facts.length
    ? facts.slice(0, 3).join(". ") + "."
    : "Изменилось содержимое или оформление блока.";
}

/** Выбираем минимальный блок, который покрывает изменённую область. */
export function explain(
  area: ChangeArea,
  before: Block[],
  after: Block[],
  point?: { x: number; y: number },
): { key: string | undefined; summary: string } {
  const x = point?.x ?? (area.left + area.right) / 2,
    y = point?.y ?? (area.top + area.bottom) / 2;
  const matches = after.filter(
    (b) =>
      x >= b.left &&
      x <= b.left + b.width &&
      y >= b.top &&
      y <= b.top + b.height,
  );
  const block = matches.sort(
    (a, b) => a.width * a.height - b.width * b.height,
  )[0];
  if (area.removed)
    return {
      key: undefined,
      summary:
        "Участок стал короче или был удалён. Комментарий относится к странице.",
    };
  if (!block && point) return explain(area, before, after);
  if (!block)
    return { key: undefined, summary: "Изменился этот участок страницы." };
  const old = before.find((b) => b.key === block.key && b.kind === block.kind);
  return {
    key: block.key,
    summary: old
      ? describe(old, block)
      : block.key.startsWith("id:")
        ? "В этой версии блок появился или изменился."
        : "Изменился этот участок страницы.",
  };
}
