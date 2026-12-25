import { test } from "node:test";
import assert from "node:assert/strict";
import { visibleRect } from "../../packages/sdk/src/anchors.ts";

test("за пределами экрана SDK не измеряет предков, внутри учитывает обрезку", () => {
  globalThis.innerWidth = 1280;
  globalThis.innerHeight = 720;
  globalThis.ShadowRoot = class {};
  globalThis.getComputedStyle = (node) => node.style;
  let reads = 0;
  const parentElement = {
    style: { overflowX: "visible", overflowY: "hidden" },
    getBoundingClientRect() {
      reads++;
      return { top: 10, bottom: 30, left: 0, right: 40 };
    },
  };
  const button = {
    parentElement,
    isConnected: true,
    closest: () => null,
    style: { visibility: "visible", display: "block" },
    getBoundingClientRect: () => ({
      top: 1200,
      bottom: 1250,
      left: 5,
      right: 125,
    }),
  };
  for (let i = 0; i < 100; i++) assert.equal(visibleRect(button), null);
  assert.equal(reads, 0);
  button.getBoundingClientRect = () => ({
    top: 0,
    bottom: 50,
    left: 5,
    right: 125,
  });
  assert.deepEqual(visibleRect(button), {
    left: 5,
    top: 10,
    width: 120,
    height: 20,
  });
  assert.equal(reads, 1);
});
