import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference rows for a six-color 3x2 input.

it.each([
  { options: ["-filter", "Point", "-resize", "5x2!"], rows: "ff0000ff000000ff000000ff0000ffffff00ffff0000ffffff00ffff00ff" },
  { options: ["-filter", "Triangle", "-resize", "5x2!"], rows: "ff000099660000ff000066990000ffffff0099ff6600ffff9966ffff00ff" },
  { options: ["-filter", "Lanczos", "-resize", "5x2!"], rows: "ff0008ab6e0000ff00006eab0800fffff70091ff5400ffff9154ffff00f7" },
  { options: ["-filter", "Point", "+filter", "-resize", "5x2!"], rows: "ff0b009e71000fe41c0267a40f00fffff00098fd5b1cf0e48e61fff400ff" },
  { options: ["-resize", "5x2!"], rows: "ff0b009e71000fe41c0267a40f00fffff00098fd5b1cf0e48e61fff400ff" },
  { options: ["-filter", "Point", "-resize", "5x2!", "+filter"], rows: "ff0000ff000000ff000000ff0000ffffff00ffff0000ffffff00ffff00ff" },
  { options: ["-resize", "5x2!", "-filter", "Point"], rows: "ff0b009e71000fe41c0267a40f00fffff00098fd5b1cf0e48e61fff400ff" },
])(`selects and resets montage resize filters via sync: $options`, async ({ options, rows }) => {
  const input = new Uint8Array([...new TextEncoder().encode("P6\n3 2\n255\n"), ...Buffer.from("ff000000ff000000ffffff0000ffffff00ff", "hex")]);
  const files = new Map([["/in.ppm", input]]);

  const args = ["/in.ppm", ...options, "-tile", "1x", "-geometry", "+0+0", "-depth", "8", "ppm:-"];
  let output: Uint8Array;
  {
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    output = result.stdoutBytes!;
  }
  const actual = decodeImage(output);
  expect([actual.width, actual.height]).toEqual([5, 2]);
  const rgb = Buffer.from(rows, "hex");
  expect(actual.data).toEqual(new Uint8Array(Array.from({ length: 10 }, (_, pixel) => [...rgb.subarray(pixel * 3, pixel * 3 + 3), 255]).flat()));
});

it.each([
  { args: ["/out.ppm", "-filter"], error: "missing argument for -filter" },
  { args: ["-filter", "banana", "/out.ppm"], error: "unrecognized image filter 'banana'" },
])(`rejects invalid montage filter settings via sync: $args`, async ({ args, error }) => {
  const original = new TextEncoder().encode("existing output");
  const files = new Map([["/out.ppm", original]]);

  const argv = ["xc:red", ...args];
  const result = runMontageCliSync(argv, files);
  expect(result).toMatchObject({ exitCode: 1, stdout: "", stderr: `montage: ${error}\n` });
  expect(files.get("/out.ppm")).toEqual(original);
});
