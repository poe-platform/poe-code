import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

const colors: Record<string, number[]> = {
  R: [255, 0, 0], G: [0, 255, 0], B: [0, 0, 255], Y: [255, 255, 0],
  K: [0, 0, 0], W: [255, 255, 255], C: [0, 255, 255], M: [255, 0, 255]
};

// Native ImageMagick RGB grids, including the filename-selector control.

it.each([
  { options: ["tile.ppm", "-crop", "1x1+1+1"], grid: "Y" },
  { options: ["tile.ppm", "-crop", "1x1"], grid: "RGBY" },
  { options: ["tile.ppm[1x1+1+1]"], grid: "Y" },
  { options: ["-crop", "1x1", "tile.ppm"], grid: "RGBY" },
  { options: ["tile.ppm", "-flop", "-crop", "1x1"], grid: "GRYB" },
  { options: ["tile.ppm", "-crop", "1x1", "-flop"], grid: "RGBY" },
  { options: ["tile.ppm", "-gravity", "southeast", "-crop", "1x1+0+0"], grid: "Y" },
  { options: ["-size", "3x2", "xc:red", "-crop", "2x1+0+0", "xc:blue"], grid: "RRBBBWWBBB", width: 5, height: 2 },
  { options: ["-size", "3x2", "xc:red", "xc:blue", "-crop", "2x1+0+0"], grid: "RRBB" },
  { options: ["-size", "3x2", "(", "xc:red", "-crop", "2x1+0+0", ")", "xc:blue"], grid: "RRBBBWWBBB", width: 5, height: 2 },
])(`crops montage inputs via sync: $options`, async ({ options, grid, width = grid.length, height = 1 }) => {
  const files = new Map<string, Uint8Array>();

  for (const [name, pixels] of [["tile.ppm", "RGBY"]] as const) {
    const bytes = new Uint8Array([...new TextEncoder().encode("P6\n2 2\n255\n"), ...[...pixels].flatMap(pixel => colors[pixel]!)]);
    files.set(name, bytes);

  }
  const args = ["-geometry", "+0+0", "-tile", "x1", ...options, "-depth", "8", "ppm:-"];
  let output: Uint8Array;
  {
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    output = result.stdoutBytes!;
  }
  const actual = decodeImage(output);
  expect([actual.width, actual.height]).toEqual([width, height]);
  expect(actual.data).toEqual(new Uint8Array([...grid].flatMap(pixel => [...colors[pixel]!, 255])));
});

it("rejects a missing montage crop geometry", () => {
  expect(runMontageCliSync(["-crop"], new Map())).toMatchObject({
    exitCode: 1, stderr: "montage: missing argument for -crop\n"
  });
});
