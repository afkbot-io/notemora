import { expect, test } from "@playwright/test";
import { expectAligned, openWidget } from "./widget-fixture.mjs";

test("picking previews the exact block under the mouse without activating the page", async ({
  page,
  context,
}) => {
  const { widget, panel, target, confirm } = await openWidget(page, context);
  const nested = page.locator("#nested");
  await widget.getByRole("button", { name: /Выбрать блок/ }).click();
  await nested.hover();
  const preview = widget.locator('[data-review-highlight="pick"]');
  await expectAligned(preview, nested);
  await expect(widget.locator(".target-label")).toHaveText("Кнопка");
  await page.keyboard.press("ArrowUp");
  await expectAligned(preview, target);
  await expect(widget.locator(".target-label")).toHaveText("Способ получения");
  await page.keyboard.press("ArrowDown");
  await expectAligned(preview, nested);
  await confirm.hover();
  await expectAligned(preview, confirm);
  await widget
    .getByRole("button", { name: "Отменить выбор", exact: true })
    .hover();
  await expect(preview).toBeHidden();
  await confirm.hover();
  await confirm.click();
  await expect(
    panel.getByRole("textbox", { name: "Комментарий", exact: true }),
  ).toBeVisible();
  await expect(panel.locator("header strong").first()).toHaveText(
    "Подтвердить заказ",
  );
  await expectAligned(
    widget.locator('[data-review-highlight="selected"]'),
    confirm,
  );
  await expect(page.locator("body")).not.toHaveAttribute("data-activated");
});

test("the keyboard can reach and select a visible SVG inside an open shadow root", async ({
  page,
  context,
}) => {
  const { widget, panel, target } = await openWidget(page, context);
  await target.evaluate((card) => {
    const host = document.createElement("div");
    card.append(host);
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `<button style="padding:12px">
      <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"
        style="display:block;pointer-events:none">
        <circle cx="12" cy="12" r="8" />
      </svg>
    </button>`;
    root.querySelector("button").onclick = () => {
      document.body.dataset.activated = "true";
    };
  });
  const svg = target.locator("svg");
  const preview = widget.locator('[data-review-highlight="pick"]');
  await widget.getByRole("button", { name: /Выбрать блок/ }).click();
  await target.locator("svg").locator("..").hover();
  await expectAligned(
    preview,
    target.getByRole("button", { name: "", exact: true }),
  );
  await page.keyboard.press("ArrowDown");
  await expectAligned(preview, svg);
  await page.keyboard.press("Enter");
  await expect(
    panel.getByRole("textbox", { name: "Комментарий" }),
  ).toBeVisible();
  await expectAligned(
    widget.locator('[data-review-highlight="selected"]'),
    svg,
  );
  await expect(page.locator("body")).not.toHaveAttribute("data-activated");
});

test("show block highlights its target while keeping the discussion and draft open", async ({
  page,
  context,
}) => {
  const { widget, panel, target } = await openWidget(page, context, {
    existing: true,
    belowFold: true,
  });
  await page.setViewportSize({ width: 2000, height: 900 });
  await page.addStyleTag({ content: "main { margin-left: 60vw; }" });
  await panel.locator(".row").click();
  await panel
    .getByRole("textbox", { name: "Ответить", exact: true })
    .fill("Сохранить черновик");
  const panelBefore = await panel.boundingBox();
  await page.clock.install();
  await panel
    .getByRole("button", { name: "Показать блок", exact: true })
    .click();
  await expect(panel).toBeVisible();
  await expect(
    panel.getByRole("textbox", { name: "Ответить", exact: true }),
  ).toHaveValue("Сохранить черновик");
  const reveal = widget.locator('[data-review-highlight="reveal"]');
  await expectAligned(reveal, target);
  expect(await panel.boundingBox()).toEqual(panelBefore);
  await page.evaluate(() => window.scrollBy(0, 60));
  await expectAligned(reveal, target);
  expect(await panel.boundingBox()).toEqual(panelBefore);
  await page.clock.fastForward(1000);
  await expect(reveal).toBeVisible();
  await page.clock.fastForward(4000);
  await expect(reveal).toHaveCount(0);
  expect(await panel.boundingBox()).toEqual(panelBefore);
  await expect(
    panel.getByRole("textbox", { name: "Ответить", exact: true }),
  ).toHaveValue("Сохранить черновик");
});

test("canceling a reveal or changing page never reopens the old discussion", async ({
  page,
  context,
}) => {
  const { widget, panel } = await openWidget(page, context, { existing: true });
  await panel.locator(".row").click();
  await page.clock.install();
  await panel
    .getByRole("button", { name: "Показать блок", exact: true })
    .click();
  await widget.getByRole("button", { name: /^Комментарии/ }).click();
  await page.clock.fastForward(5000);
  await expect(panel).toHaveCount(0);
  await expect(widget.locator(".target-highlight")).toBeHidden();
  await widget.getByRole("button", { name: /^Комментарии/ }).click();
  await panel
    .getByRole("button", { name: "Показать блок", exact: true })
    .click();
  await page.evaluate(() => {
    window.pageKey = "other-page";
    window.review.refreshContext();
  });
  await page.clock.fastForward(5000);
  await expect(widget.locator(".target-highlight")).toBeHidden();
  await expect(panel.getByRole("textbox")).toHaveCount(0);
  await page.evaluate(() => window.review.destroy());
  await page.clock.fastForward(5000);
  await expect(widget).toHaveCount(0);
});

test("keyboard picking and Escape keep the focused block and existing draft", async ({
  page,
  context,
}) => {
  const { widget, panel, confirm } = await openWidget(page, context);
  await panel.getByRole("button", { name: "Закрыть комментарии" }).click();
  await confirm.focus();
  await page.keyboard.press("c");
  await expectAligned(
    widget.locator('[data-review-highlight="pick"]'),
    confirm,
  );
  await page.keyboard.press("Enter");
  await expect(panel.locator("header strong").first()).toHaveText(
    "Подтвердить заказ",
  );
  await expect(page.locator("body")).not.toHaveAttribute("data-activated");
  await panel.getByRole("textbox").fill("Черновик");
  await page.clock.install();
  await panel
    .getByRole("button", { name: "Показать блок", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(panel.getByRole("textbox")).toHaveValue("Черновик");
  await page.clock.fastForward(5000);
  await expect(panel.getByRole("textbox")).toHaveValue("Черновик");
});

test("a delayed host refresh preserves a block already selected on the new page", async ({
  page,
  context,
}) => {
  const { widget, panel, confirm } = await openWidget(page, context);
  await page.evaluate(() => {
    window.pageKey = "next-page";
  });
  await widget.getByRole("button", { name: /Выбрать блок/ }).click();
  await confirm.click();
  await panel.getByRole("textbox").fill("Черновик новой страницы");
  await page.evaluate(() => window.review.refreshContext());
  await expect(panel.getByRole("textbox")).toHaveValue(
    "Черновик новой страницы",
  );
});

test("a hidden source block reports the problem without closing the discussion", async ({
  page,
  context,
}) => {
  const { panel, target } = await openWidget(page, context, { existing: true });
  await panel.locator(".row").click();
  await target.evaluate((node) => {
    node.hidden = true;
  });
  await panel
    .getByRole("button", { name: "Показать блок", exact: true })
    .click();
  await expect(panel.getByRole("alert")).toContainText("скрыт");
  await expect(
    panel.getByRole("textbox", { name: "Ответить", exact: true }),
  ).toBeVisible();
});

test("normal motion pulses the reveal and keyboard focus returns to the same action", async ({
  page,
  context,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const { widget, panel } = await openWidget(page, context, { existing: true });
  await panel.locator(".row").click();
  const show = panel.getByRole("button", {
    name: "Показать блок",
    exact: true,
  });
  await show.focus();
  await page.keyboard.press("Enter");
  const reveal = widget.locator('[data-review-highlight="reveal"]');
  await expect(reveal).toBeVisible();
  await expect(reveal).toHaveCSS("animation-name", "review-locate");
  await expect
    .poll(() =>
      reveal.evaluate((node) => Number(getComputedStyle(node).opacity)),
    )
    .toBeLessThan(0.9);
  await expect(show).toBeFocused({ timeout: 10_000 });
});

test("interacting with the page clears the highlight and keeps the discussion open", async ({
  page,
  context,
}) => {
  const { widget, panel } = await openWidget(page, context, { existing: true });
  await panel.locator(".row").click();
  await page.clock.install();
  await panel
    .getByRole("button", { name: "Показать блок", exact: true })
    .click();
  const input = page.getByRole("textbox", {
    name: "Поле страницы",
    exact: true,
  });
  await input.click();
  await input.fill("Текст страницы");
  await page.clock.fastForward(5000);
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("Текст страницы");
  await expect(panel).toBeVisible();
  await expect(widget.locator('[data-review-highlight="reveal"]')).toHaveCount(
    0,
  );
});

for (const width of [320, 390, 480]) {
  test(`toolbar and reveal remain usable at ${width}px`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    const { widget, panel, target } = await openWidget(page, context, {
      existing: true,
    });
    const toolbar = widget.getByRole("toolbar", { name: "Режим комментариев" });
    await expect
      .poll(async () => {
        const bounds = await toolbar.boundingBox();
        return (
          bounds !== null && bounds.x >= 0 && bounds.x + bounds.width <= width
        );
      })
      .toBe(true);
    await expect
      .poll(() =>
        toolbar.evaluate((node) => node.scrollWidth <= node.clientWidth),
      )
      .toBe(true);
    await panel.locator(".row").click();
    await panel
      .getByRole("button", { name: "Показать блок", exact: true })
      .click();
    await expect(panel).toBeVisible();
    await expectAligned(
      widget.locator('[data-review-highlight="reveal"]'),
      target,
    );
    await expect(widget.locator('[data-review-highlight="reveal"]')).toHaveCSS(
      "animation-name",
      "none",
    );
  });
}

test.describe("touch selection", () => {
  test.use({ hasTouch: true });
  test("drag preview and release select the block under the finger", async ({
    page,
    context,
  }) => {
    const { widget, panel, target, confirm } = await openWidget(page, context);
    await widget.getByRole("button", { name: /Выбрать блок/ }).click();
    const first = await target.boundingBox();
    await target.dispatchEvent("pointerdown", {
      pointerType: "touch",
      clientX: first.x + 30,
      clientY: first.y + 30,
    });
    await expectAligned(
      widget.locator('[data-review-highlight="pick"]'),
      target,
    );
    await target.dispatchEvent("pointercancel", { pointerType: "touch" });
    await expect(widget.locator('[data-review-highlight="pick"]')).toBeHidden();
    const second = await confirm.boundingBox();
    await target.dispatchEvent("pointerdown", {
      pointerType: "touch",
      clientX: first.x + 30,
      clientY: first.y + 30,
    });
    await target.dispatchEvent("pointermove", {
      pointerType: "touch",
      clientX: second.x + 20,
      clientY: second.y + 20,
    });
    await expectAligned(
      widget.locator('[data-review-highlight="pick"]'),
      confirm,
    );
    await target.dispatchEvent("pointerup", {
      pointerType: "touch",
      clientX: second.x + 20,
      clientY: second.y + 20,
    });
    await expect(panel.locator("header strong").first()).toHaveText(
      "Подтвердить заказ",
    );
    await expect(page.locator("body")).not.toHaveAttribute("data-activated");
  });
});

test("показ блока ждёт компонент, который появился после начала перехода", async ({
  page,
  context,
}) => {
  const { widget, panel, target } = await openWidget(page, context, {
    existing: true,
  });
  await panel.locator(".row").click();
  await target.evaluate((node) => {
    const placeholder = document.createComment("loading");
    node.replaceWith(placeholder);
    document.addEventListener(
      "fixture-component-ready",
      () => placeholder.replaceWith(node),
      { once: true },
    );
  });
  await panel
    .getByRole("button", { name: "Показать блок", exact: true })
    .click();
  await page.evaluate(() =>
    document.dispatchEvent(new Event("fixture-component-ready")),
  );
  await expectAligned(
    widget.locator('[data-review-highlight="reveal"]'),
    target,
  );
});

test("показ блока раскрывает HTML-аккордеон и прокручивает вложенный контейнер", async ({
  page,
  context,
}) => {
  const { widget, panel, target } = await openWidget(page, context, {
    existing: true,
  });
  await panel.locator(".row").click();
  await target.evaluate((node) => {
    const scroll = document.createElement("section");
    scroll.id = "fixture-scroll";
    scroll.style.cssText = "height:220px; width:500px; overflow:auto";
    const filler = document.createElement("div");
    filler.style.height = "600px";
    const accordion = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "Параметры доставки";
    node.before(scroll);
    scroll.append(filler, accordion);
    accordion.append(summary, node);
  });
  await panel
    .getByRole("button", { name: "Показать блок", exact: true })
    .click();
  await expect(page.locator("#fixture-scroll details")).toHaveAttribute(
    "open",
    "",
  );
  await expect
    .poll(() =>
      page.locator("#fixture-scroll").evaluate((node) => node.scrollTop),
    )
    .toBeGreaterThan(300);
  await expectAligned(
    widget.locator('[data-review-highlight="reveal"]'),
    target,
  );
});

test("показ блока работает в Storybook по ключу истории", async ({
  page,
  context,
}) => {
  const { widget, panel, target } = await openWidget(page, context, {
    existing: true,
    surface: "storybook",
    pageKey: "checkout--delivery",
    pageUrl: "http://127.0.0.1:5999/iframe.html?id=checkout--delivery",
    belowFold: true,
  });
  await panel.locator(".row").click();
  await panel
    .getByRole("button", { name: "Показать блок", exact: true })
    .click();
  await expectAligned(
    widget.locator('[data-review-highlight="reveal"]'),
    target,
  );
});

test("поиск сохраняет выделение при перерисовке списка", async ({
  page,
  context,
}) => {
  const { panel } = await openWidget(page, context);
  const search = panel.getByRole("searchbox", { name: "Поиск комментариев" });
  await search.fill("Старый текст");
  await search.evaluate((input) => {
    input.setSelectionRange(0, 6);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await expect(search).toBeFocused();
  await page.keyboard.insertText("Новый");
  await expect(search).toHaveValue("Новый текст");
});
