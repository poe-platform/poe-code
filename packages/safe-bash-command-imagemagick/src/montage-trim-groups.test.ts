import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

const colors: Record<string, number[]> = {
  R: [255, 0, 0], G: [0, 255, 0], B: [0, 0, 255], Y: [255, 255, 0],
  K: [0, 0, 0], W: [255, 255, 255], C: [0, 255, 255], M: [255, 0, 255]
};

// Pixel grids verified against native ImageMagick, including ungrouped controls.

it.each([
  { inputs: ["(", "in.ppm", "-trim", ")", "in.ppm"], width: 6, height: 3, grid: "KKWWWWWWWKKWWWWWWW" },
  { inputs: ["in.ppm", "(", "in.ppm", "-trim", ")"], width: 6, height: 3, grid: "WWWWWWWKKWKKWWWWWW" },
  { inputs: ["in.ppm", "in.ppm", "-trim"], width: 4, height: 1, grid: "KKKK" },
  { inputs: ["in.ppm", "in.ppm"], width: 8, height: 3, grid: "WWWWWWWWWKKWWKKWWWWWWWWW" }
])(`scopes montage trim via sync: $inputs`, async ({ inputs, width, height, grid }) => {
  const bytes = new Uint8Array([...new TextEncoder().encode("P6\n4 3\n255\n"), ...[..."WWWWWKKWWWWW"].flatMap(pixel => colors[pixel]!)]);
  const files = new Map([["in.ppm", bytes]]);

  const args = ["-geometry", "+0+0", "-tile", "2x1", ...inputs, "-depth", "8", "ppm:-"];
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
