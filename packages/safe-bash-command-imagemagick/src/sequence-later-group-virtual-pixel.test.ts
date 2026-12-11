import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

  // Native ImageMagick 7.1.2-35 Q16-HDRI, complete row-major RGBA8 output.
  it.each([
    { operation: "mean", flags: [], grouped: true, expected: "1917274811060e26" },
    { operation: "median", flags: [], grouped: true, expected: "11223344210b1b4b" },
    { operation: "max", flags: [], grouped: true, expected: "2122334b210b1b4b" },
    { operation: "mean", flags: ["-respect-parentheses"], grouped: true, expected: "1917274819172748" },
    { operation: "mean", flags: [], grouped: false, expected: "1917274819172748" },
  ])(`sync: $operation with a later group (scoping $flags, grouped=$grouped)`, async ({ operation, flags, grouped, expected }) => {
    const files = new Map<string, Uint8Array>();

    const argv = [...flags, "-size", "1x1", "xc:#11223344", ...(grouped ? ["("] : []),
      "-size", "1x2", "xc:#210b1b4b", ...(grouped ? ["-virtual-pixel", "transparent", ")"] : []),
      "-evaluate-sequence", operation, "+channel", "-depth", "8", "rgba:-"];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = Buffer.from("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : []);
    expect(output.toString("hex")).toBe(expected);
  });
