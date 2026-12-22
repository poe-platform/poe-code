import assert from "node:assert/strict";
import test from "node:test";
import { renderQr, type RenderOptions } from "./render.js";

const options: RenderOptions = {
  type: "ANSI", size: 3, margin: 0, dpi: 72, inline: false,
  rle: false, svgPath: false, foreground: [0, 0, 0, 255], background: [255, 255, 255, 255]
};

test("terminal quiet zones never read columns outside the symbol", async () => {
  const row = new Proxy([true], {
    get(target, key, receiver) {
      if (typeof key === "string" && Number.isInteger(Number(key)))
        assert.equal(key, "0", "quiet zones must reuse their precomputed run");
      return Reflect.get(target, key, receiver);
    }
  });
  for (const type of ["ASCII", "ASCIIi", "ANSI", "ANSI256", "UTF8", "UTF8i", "ANSIUTF8", "ANSIUTF8i", "ANSI256UTF8"] as const)
    await renderQr({ version: 1, modules: [row] }, { ...options, type, margin: 3 }, 100_000);
});

test("ANSI restores white before the right quiet zone and reset, including no margin", async () => {
  for (const margin of [0, 1, 2, 3]) {
    const bytes = await renderQr({ version: 1, modules: [[true]] }, { ...options, margin }, 100_000);
    const quiet = "  ".repeat(margin);
    assert.equal(new TextDecoder().decode(bytes).split("\n")[margin],
      `\x1b[47m${quiet}\x1b[40m  \x1b[47m${quiet}\x1b[0m`);
  }
});

test("terminal memory admission and row budget checks retain exact boundaries", async () => {
  for (const type of ["ASCII", "ANSI", "UTF8"] as const) {
    const margin = 3, width = 7, estimate = width * width * 48 + 4096;
    const symbol = { version: 1, modules: [[true]] };
    await assert.rejects(renderQr(symbol, { ...options, type, margin }, estimate - 1), /memory budget/);
    let reserved = 0, checks = 0;
    await renderQr(symbol, { ...options, type, margin }, estimate, bytes => { reserved += bytes; }, () => { checks++; });
    assert.equal(reserved, estimate);
    assert.equal(checks, type === "UTF8" ? 3 : 7);
    await assert.rejects(renderQr(symbol, { ...options, type, margin }, estimate, undefined,
      () => { throw new Error("cancelled"); }), /cancelled/);
  }
});
