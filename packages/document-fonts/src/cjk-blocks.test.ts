import { expect, it } from "vitest";
import { CJK_FONT_BLOCKS } from "./cjk-blocks.js";

it("keeps the independently compressed CJK blocks below 7.1 MB", () => {
  const size = Object.values(CJK_FONT_BLOCKS).reduce((total, [, encoded]) =>
    total + Buffer.byteLength(encoded, "base64"), 0);
  expect(size).toBeLessThan(7_100_000);
});
