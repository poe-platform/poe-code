import {spawnSync} from "node:child_process";
import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const magick = process.env.IMAGEMAGICK_TEST_BINARY ?? "magick";

for (const fixture of [
  {depth: "16", format: "rgb", hex: "1234456789abcdef13792468", pixels: [255, 0], bits: 0x40},
  {depth: "8", format: "rgba", hex: "12345680abcdef40", pixels: [0, 255], bits: 0x80},
  {depth: "8", format: "rgb", hex: "123456123456", pixels: [0, 0], bits: 0xc0},
])

  it.each([[], ["+dither"], ["-compress", "None"], ["-write", "/copy.pbm"]].map(options => ({options})))(`matches native PBM pixel decisions via sync (${fixture.hex}): %j`, async ({options}) => {
    const png = spawnSync(magick, ["-size", "2x1", "-depth", fixture.depth, "-endian", "MSB", `${fixture.format}:-`, "PNG48:-"], {input: Buffer.from(fixture.hex, "hex")});
    expect(png.status).toBe(0);
    const files = new Map<string, Uint8Array>([["/in.png", png.stdout]]);

    const args = ["/in.png", ...options, "/out.pbm"];

    const result = runConvertCliSync(args, files);
    expect(result).toMatchObject({exitCode: 0});
    for (const path of options.includes("-write") ? ["/copy.pbm", "/out.pbm"] : ["/out.pbm"]) {
      const output = files.get(path)!;
      const decoded = spawnSync(magick, ["pbm:-", "-depth", "8", "gray:-"], {input: output});
      expect(decoded.status).toBe(0);
      expect([...decoded.stdout]).toEqual(fixture.pixels);
      if (!options.includes("None")) expect(output[output.length - 1]! & 0xc0).toBe(fixture.bits);
    }
  });
