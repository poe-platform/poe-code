import { expect, test } from "vitest";
import { renderSvgDocument } from "./index.js";

const svg = '<svg width="32" height="32"><rect width="32" height="32" fill="red"/></svg>';

test.each(["png", "pdf", "ps", "eps", "svg"] as const)("admits %s parsing and rendering before allocation", async format => {
  const sizes: number[] = [];
  const result = await renderSvgDocument(svg, format, { onAllocation(bytes) { sizes.push(bytes); } });
  expect(sizes.length).toBeGreaterThan(1);
  expect(sizes.every(bytes => Number.isSafeInteger(bytes) && bytes > 0)).toBe(true);
  expect(result).toEqual(await renderSvgDocument(svg, format));
  const reason = new Error("renderer memory refused");
  for (let at = 1; at <= sizes.length; at++) {
    let calls = 0;
    await expect(renderSvgDocument(svg, format, { onAllocation() { if (++calls === at) throw reason; } })).rejects.toBe(reason);
  }
});

test("pixel admission follows requested output dimensions", async () => {
  const charges = async (width: string) => {
    let total = 0;
    await renderSvgDocument(svg, "png", { width, height: width, onAllocation(bytes) { total += bytes; } });
    return total;
  };
  expect(await charges("64") - await charges("32")).toBeGreaterThanOrEqual((64 * 64 - 32 * 32) * 4);
});

test("admits the bounded WASM instance before advanced artwork or measurement", async () => {
  const reason = new Error("no WASM memory");
  for (const source of [svg.replace('<rect ', '<rect opacity="0.5" '), '<svg><rect width="32" height="32"/></svg>']) {
    let wasm = false;
    await expect(renderSvgDocument(source, "png", { onAllocation(bytes) {
      if (bytes >= 1024 * 1024 && bytes % 65536 === 0) { wasm = true; throw reason; }
    } })).rejects.toBe(reason);
    expect(wasm).toBe(true);
  }
});

// This uses the generated instrumented renderer, so memory.grow cannot silently
// lose admission when the upstream WASM or build transformation changes.
test("WASM initial memory and growth preserve admission failure identity", async () => {
  const { createRenderer } = await import("../dist/renderer.js");
  const { loadWasm } = await import("#svg-wasm");
  const { fonts } = await import("../dist/font.js");
  const module = await loadWasm();
  const reason = new Error("WASM growth refused");
  let calls = 0;
  const renderer = createRenderer(module, bytes => {
    expect(bytes % 65536).toBe(0);
    if (++calls > 1) throw reason;
  });
  renderer.budget(100_000_000);
  expect(() => new renderer.Resvg(svg, { dpi: 96, font: {
    fontBuffers: fonts, defaultFontSize: 16, defaultFontFamily: "Liberation Sans", sansSerifFamily: "Liberation Sans"
  } })).toThrow(reason);
  expect(calls).toBeGreaterThan(1);
});
