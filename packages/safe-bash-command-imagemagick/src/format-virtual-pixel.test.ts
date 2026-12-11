import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

  it.each([
    ...[false, true].flatMap(beforeInput => [
      { options: ["-virtual-pixel", "mirror"], expected: "mirror" },
      { options: ["-virtual-pixel", "mirror", "-virtual-pixel", "tile"], expected: "tile" },
      { options: ["-virtual-pixel", "mirror", "-virtual-pixel", "tile", "+virtual-pixel"], expected: "" },
      { options: [], expected: "" }
    ].map(({ options, expected }) => ({
      input: beforeInput ? [...options, "xc:#2060b080"] : ["xc:#2060b080", ...options], expected
    }))),
    { input: ["-respect-parentheses", "-virtual-pixel", "Mirror", "(", "xc:red", "-virtual-pixel", "Tile", ")"], expected: "Mirror" },
    { input: ["-respect-parentheses", "(", "xc:red", "-virtual-pixel", "Tile", ")"], expected: "" },
    { input: ["(", "xc:red", "-virtual-pixel", "Tile", ")"], expected: "Tile" }
  ])(`sync formats virtual-pixel with $input`, async ({ input, expected }) => {
    const args = [...input, "-format", "a:%[virtual-pixel]:b", "info:/out"];
    const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

    const result = runMagickCliSync(args, files);
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: expected ? "" : "magick: unknown image property '%[virtual-pixel]'\n" });
    expect(new TextDecoder().decode(files.get("/out"))).toBe(`a:${expected}:b`);
  });
