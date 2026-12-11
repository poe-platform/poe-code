import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const layers = ["-size", "2x1", "xc:red", "(", "-size", "1x1", "xc:blue", "-repage", "+1+0", "-compose", "Clear", ")"];

// RGBA bytes observed with ImageMagick 7.1.2-35 Q16-HDRI.

for (const operation of [["-flatten"], ["-layers", "flatten"], ["-layers", "merge"], ["-mosaic"], ["-layers", "mosaic"]])
it.each([
  { name: "unscoped group setting", args: layers, expected: "0000000000000000" },
  { name: "scoped per-frame settings", args: ["-respect-parentheses", ...layers], expected: "ff0000ff00000000" },
  { name: "repeated outer setting", args: [...layers, "-compose", "Clear"], expected: "0000000000000000" },
  { name: "outer override", args: [...layers, "-compose", "Over"], expected: "ff0000ff0000ffff" },
  { name: "reset after group", args: [...layers, "+compose"], expected: "ff0000ff0000ffff" },
  { name: "nested unscoped groups", args: ["(", ...layers, ")"], expected: "0000000000000000" },
  { name: "nested scoped groups", args: ["-respect-parentheses", "(", ...layers, ")"], expected: "ff0000ff00000000" },
  { name: "restored explicit outer setting", args: ["-respect-parentheses", "-compose", "Over", ...layers], expected: "ff0000ff0000ffff" },
])(`sync: ${operation.join(" ")} uses $name`, async ({ args, expected }) => {

  const files = new Map<string, Uint8Array>();
  const argv = [...args, ...operation, "-depth", "8", "rgba:/out"];

  const result = runMagickCliSync(argv, files);
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe("");
  const bytes = files.get("/out")!;
  expect(Buffer.from(bytes).toString("hex")).toBe(expected);
});
