import { expect, test } from "vitest";
import { svgLength } from "./layout.js";
import { renderSvgDocument } from "./index.js";

// Recorded Debian librsvg 2.54.7 lengths: exit 1 and no PNG.
test.each(["0xc", "0b1100", "0o14", "12 px", "0Xcpx", "0B1100pt", "0O14mm",
  "12\tpx", "12\npx", "12\u00a0px", "px", "%", "", " ", ".", "+", "1e", "1e+px", "1e-px",
  "1.2.3px", "1e1e0px", "NaN", "Infinity", "1e999px", "25 %"])("rejects malformed length %j", value => {
  expect(() => svgLength(value, 0, 96, 80)).toThrow("Unsupported SVG length");
});

test.each([
  ["1.2e1px", 12], ["+12", 12], ["12", 12], [" 12px ", 12], ["\t12px\n", 12],
  [".5px", 0.5], ["12.", 12], ["1.e1px", 10], ["12E+0PX", 12], ["120e-1", 12],
  ["-2px", -2], ["0px", 0], ["012px", 12], ["25%", 20], ["2em", 32], ["2ex", 16]
] as const)("preserves decimal length %j", (value, expected) => {
  expect(svgLength(value, 0, 96, 80)).toBe(expected);
});

test("rejects a long decimal followed by an invalid suffix", () => {
  expect(() => svgLength(`1.${"0".repeat(100_000)} px`, 0)).toThrow("Unsupported SVG length");
});

test("rejects malformed render dimensions before returning image bytes", async () => {
  await expect(renderSvgDocument('<svg width="12" height="8"/>', "png", { width: "0xc" }))
    .rejects.toThrow("Unsupported SVG length");
});
