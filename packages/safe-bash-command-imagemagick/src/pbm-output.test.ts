import { decodeImage } from "@poe-code/image-ast";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

for (const fixture of [
  {depth: "16", format: "rgb", hex: "1234456789abcdef13792468", pixels: [255, 0], bits: 0x40},
  {depth: "8", format: "rgba", hex: "12345680abcdef40", pixels: [0, 255], bits: 0x80},
  {depth: "8", format: "rgb", hex: "123456123456", pixels: [0, 0], bits: 0xc0},
])

  it.each([[], ["+dither"], ["-compress", "None"], ["-write", "/copy.pbm"]].map(options => ({options})))(`matches native PBM pixel decisions via sync (${fixture.hex}): %j`, async ({options}) => {
    const png = readFileSync(new URL(`./fixtures/pbm-${fixture.hex}.png`, import.meta.url));
    const files = new Map<string, Uint8Array>([["/in.png", png]]);

    const args = ["/in.png", ...options, "/out.pbm"];

    const result = runConvertCliSync(args, files);
    expect(result).toMatchObject({exitCode: 0});
    for (const path of options.includes("-write") ? ["/copy.pbm", "/out.pbm"] : ["/out.pbm"]) {
      const output = files.get(path)!;
      expect(Array.from(decodeImage(output).data)).toEqual(fixture.pixels.flatMap(value => [value, value, value, 255]));
      if (!options.includes("None")) expect(output[output.length - 1]! & 0xc0).toBe(fixture.bits);
    }
  });
