import { decodeImage } from "@poe-code/image-ast";

import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

it.each([[], ["-support", "0.5"], ["-support", "1"], ["-support", "2"]].map(options => ({ options })))(`accepts montage support via sync: $options`, async ({ options }) => {
  const width = 5, height = 2;
  const pixels = "ff0b009e71000fe41c0267a40f00fffff00098fd5b1cf0e48e61fff400ff";
  const inputs = ["tile.ppm", ...options, "-resize", "5x2!"];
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

it("rejects a missing montage support argument", () => {
  expect(runMontageCliSync(["-support"], new Map())).toMatchObject({
    exitCode: 1, stdout: "", stderr: "montage: missing argument for -support\n"
  });
});
