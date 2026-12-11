import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Complete big-endian RGBA16 output from ImageMagick 7.1.2-35 Q16-HDRI.
const cases = [
  { amount: "100x100", alpha: "", operation: "-composite", hex: "f3f3c6c6b9b9ffff" },
  { amount: "80x80", alpha: "", operation: "-composite", hex: "c3299f059494ffff" },
  { amount: "50x50", alpha: "", operation: "-composite", hex: "79fa63635cddffff" },
  { amount: "30x70", alpha: "", operation: "-composite", hex: "5daa64977528ffff" },
  { amount: undefined, alpha: "", operation: "-composite", hex: "f3f3c6c6b9b9ffff" },
  { amount: "100x100", alpha: "c0", operation: "-composite", hex: "b7ae95aa8bd7ffff" },
  { amount: undefined, alpha: "", operation: "-flatten", hex: "ffffffffffffffff" },
  { amount: "80x80", alpha: "", operation: "-flatten", hex: "ffffffffe67fffff" },
];

for (const depth of [8, 16])
for (const activateAlpha of [false, true])
it.each(cases)(`sync RGBA${depth} alpha=${activateAlpha} $operation Blend $amount opacity=$alpha preserves brightness`, async ({ amount, alpha, operation, hex }) => {
  const argv = [`xc:#336699${alpha}`, ...(activateAlpha ? ["-alpha", "on"] : []), `xc:#c06020${alpha}`,
    "-compose", "Blend", ...(amount === undefined ? [] : ["-define", `compose:args=${amount}`]),
    operation, "-depth", String(depth), "-endian", "MSB", "rgba:-"];

  const files = new Map<string, Uint8Array>();

  const result = runMagickCliSync(argv, files);
  expect({ exitCode: result.exitCode, stderr: result.stderr })
    .toEqual({ exitCode: 0, stderr: "" });
  const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
  const expected = depth === 16 ? Buffer.from(hex, "hex") : Uint8Array.from({ length: 4 }, (_, channel) =>
    Math.round(Buffer.from(hex, "hex").readUInt16BE(channel * 2) / 257));
  expect(Buffer.from(bytes)).toEqual(Buffer.from(expected));
});
