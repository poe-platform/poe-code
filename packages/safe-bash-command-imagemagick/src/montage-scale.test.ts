import { decodeImage } from "@poe-code/image-ast";

import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

it.each([
  { inputs: ["tile.ppm", "-scale", "3x1!"], width: 3, height: 1, pixels: "80008080804080ff00" },
  { inputs: ["tile.ppm", "-scale", "1x1"], width: 1, height: 1, pixels: "808040" },
  { inputs: ["tile.ppm", "-thumbnail", "1x1"], width: 1, height: 1, pixels: "808040" },
  { inputs: ["-size", "3x2", "xc:red", "-thumbnail", "2x1!", "-scale", "4x2!"], width: 4, height: 2, pixels: "ff0000".repeat(8) },
  { inputs: ["-size", "3x2", "xc:red", "-scale", "4x2!", "-thumbnail", "2x1!"], width: 2, height: 1, pixels: "ff0000".repeat(2) },
  { inputs: ["tile.ppm", "-thumbnail", "1x1", "-scale", "3x1!"], width: 3, height: 1, pixels: "808040".repeat(3) },
  { inputs: ["tile.ppm", "-scale", "2x2!", "-thumbnail", "1x1"], width: 1, height: 1, pixels: "808040" },
  { inputs: ["-scale", "3x1!", "tile.ppm"], width: 3, height: 1, pixels: "80008080804080ff00" },
  { inputs: ["tile.ppm", "-scale", "1x1", "-scale", "3x1!"], width: 3, height: 1, pixels: "808040808040808040" },
  { inputs: ["tile.ppm", "-scale", "3x1!", "-rotate", "90"], width: 1, height: 3, pixels: "80008080804080ff00" },
  { inputs: ["tile.ppm", "-rotate", "90", "-scale", "3x1!"], width: 3, height: 1, pixels: "808080808040808000" },
  { inputs: ["(", "tile.ppm", "-scale", "1x1", ")", "(", "tile.ppm", "-scale", "3x1!", ")"], width: 4, height: 1, pixels: "80804080008080804080ff00" }
])(`scales montage inputs via sync: $inputs`, async ({ inputs, width, height, pixels }) => {
  const bytes = Buffer.concat([Buffer.from("P6\n2 2\n255\n"), Buffer.from("ff000000ff000000ffffff00", "hex")]);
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

it(`reports a missing montage scale geometry via sync`, async () => {
  const args = ["-scale"];

  const result = runMontageCliSync(args, new Map());
  expect(result).toMatchObject({ exitCode: 1, stderr: "montage: missing argument for -scale\n" });
});
