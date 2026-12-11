import { decodeImage } from "@poe-code/image-ast";

import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

it.each([
  { inputs: ["tile.ppm", "-distort", "AffineProjection", "1,0,0,1,1,0"], pixels: "ff0000ff080000f710ffff00fff70808ffef" },
  { inputs: ["tile.ppm", "-distort", "AffineProjection", "1,0,0,1,0,0"], pixels: "ff080000f7100800f7fff70808ffeff700ff" },
  { inputs: ["tile.ppm"], pixels: "ff000000ff000000ffffff0000ffffff00ff" }
])(`applies affine projection before montage layout via sync: $inputs`, async ({ inputs, pixels }) => {
  const width = 3, height = 2;
  const bytes = Buffer.concat([Buffer.from("P6\n3 2\n255\n"), Buffer.from("ff000000ff000000ffffff0000ffffff00ff", "hex")]);
  const files = new Map([["tile.ppm", bytes]]);

  const args = ["-geometry", "+0+0", "-tile", "x1", ...inputs, "-depth", "8", "ppm:-"];
  let output: Uint8Array;
  {
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    output = result.stdoutBytes!;
  }
  const actual = decodeImage(output);
  expect([actual.width, actual.height]).toEqual([width, height]);
  const rgb = Buffer.from(pixels, "hex");
  expect(actual.data).toEqual(Uint8Array.from(Array.from({ length: width * height }, (_, index) =>
    [...rgb.subarray(index * 3, index * 3 + 3), 255]).flat()));
});
