import { decodeImage } from "@poe-code/image-ast";

import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

it.each([
  { page: [], format: "%wx%h|%g|%W|%H", expected: "2x1|0x0+0+0|0|0" },
  { page: ["-page", "9x8-2+3"], format: "%wx%h|%g|%W|%H", expected: "2x1|9x8-2+3|9|8" },
  { page: ["-page", "9x8-2+3", "+page"], format: "%wx%h|%g|%W|%H", expected: "2x1|0x0+0+0|0|0" },
  { page: [], format: "%wx%h", expected: "2x1" }
])(`reports montage virtual page separately from raster size via sync: $page $format`, async ({ page, format, expected }) => {
  const args = ["xc:red", "xc:blue", "-tile", "2x1", "-geometry", "+0+0", ...page, "-format", format, "info:"];

  {
    const result = runMontageCliSync(args, new Map());
    expect(result).toMatchObject({ exitCode: 0, stdout: expected, stderr: "" });
  }
});

  it(`preserves page metadata and raster pixels for file-backed montage via sync`, async () => {
    const files = new Map([["tile.ppm", Buffer.from("P3\n1 1\n255\n255 0 0\n")]]);

    const args = ["tile.ppm", "tile.ppm", "-tile", "2x1", "-geometry", "+0+0", "-page", "9x8-2+3", "miff:-"];
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const image = decodeImage(result.stdoutBytes!);
    expect(image).toMatchObject({ width: 2, height: 1, virtualCanvas: { width: 9, height: 8, x: -2, y: 3 } });
    expect(image.data).toEqual(Uint8Array.of(255, 0, 0, 255, 255, 0, 0, 255));
  });

  it(`rejects missing montage page geometry via sync`, async () => {
    const args = ["-page"];

    const result = runMontageCliSync(args, new Map());
    expect(result).toMatchObject({ exitCode: 1, stdout: "", stderr: "montage: missing argument for -page\n" });
  });
