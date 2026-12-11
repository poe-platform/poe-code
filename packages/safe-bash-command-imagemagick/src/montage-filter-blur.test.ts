import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";

import { decodeImage } from "@poe-code/image-ast";

import { onTestFinished, expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

it.each([
  { inputs: ["tile.ppm", "-define", "filter:blur=0.5", "-resize", "5x2!"], pixels: "ff0000ff000000ff000000ff0000ffffff00ffff0000ffffff00ffff00ff" },
  { inputs: ["tile.ppm", "-define", "filter:blur=2", "-resize", "5x2!"], pixels: "ab9222819746608e714a769e4353c9acbc3689b561719f8e687eb96d54dd" },
  { inputs: ["tile.ppm", "-define", "filter:blur=2", "+define", "filter:blur", "-resize", "5x2!"], pixels: "ff0b009e71000fe41c0267a40f00fffff00098fd5b1cf0e48e61fff400ff" },
  { inputs: ["tile.ppm", "-define", "filter:blur=2", "-resize", "5x2!", "+define", "filter:blur"], pixels: "ab9222819746608e714a769e4353c9acbc3689b561719f8e687eb96d54dd" },
  { inputs: ["tile.ppm", "-resize", "5x2!"], pixels: "ff0b009e71000fe41c0267a40f00fffff00098fd5b1cf0e48e61fff400ff" }
])(`filters montage input resizing via sync: $inputs`, async ({ inputs, pixels }) => {
  const width = 5, height = 2;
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

it.each([
  { args: ["-define"], error: "missing argument for -define" },
  { args: ["+define"], error: "missing argument for +define" },
  { args: ["-define", "filter:blur=bad"], error: "Invalid filter define: filter:blur=bad" }
])(`rejects invalid montage filter defines via sync: $args`, async ({ args, error }) => {
  const files = new Map<string, Uint8Array>();
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const result = runMontageCliSync(args, files);
  expect(result).toMatchObject({ exitCode: 1, stdout: "", stderr: `montage: ${error}\n` });
  expect(files.size).toBe(0);
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
