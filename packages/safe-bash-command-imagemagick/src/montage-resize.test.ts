import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";

import { decodeImage } from "@poe-code/image-ast";

import { onTestFinished, expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

it.each([
  { inputs: ["tile.ppm", "-resize", "3x1!"], width: 3, height: 1, pixels: "80008f80804080ff00" },
  { inputs: ["-resize", "3x1!", "tile.ppm"], width: 3, height: 1, pixels: "80008f80804080ff00" },
  { inputs: ["tile.ppm", "-resize", "1x1"], width: 1, height: 1, pixels: "808040" },
  { inputs: ["-resize", "1x1", "tile.ppm"], width: 1, height: 1, pixels: "808040" },
  { inputs: ["tile.ppm", "-thumbnail", "1x1"], width: 1, height: 1, pixels: "808040" },
  { inputs: ["tile.ppm", "-resize", "3x1!", "-flop"], width: 3, height: 1, pixels: "80ff0080804080008f" }
])(`filters montage input resizing via sync: $inputs`, async ({ inputs, width, height, pixels }) => {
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

it(`rejects a missing montage resize geometry via sync`, async () => {
  const files = new Map<string, Uint8Array>();
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const args = ["-resize"];
  const result = runMontageCliSync(args, files);
  expect(result).toMatchObject({ exitCode: 1, stdout: "", stderr: "montage: missing argument for -resize\n" });
  expect(files.size).toBe(0);
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
