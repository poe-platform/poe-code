import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

it.each([
  { options: ["-border", "0"], width: 1 },
  { options: ["-border", "2"], width: 5 },
  { options: ["+border"], width: 1 },
  { options: ["-border", "1", "+border"], width: 1 },
  { options: ["-border", "1", "+border", "-border", "2"], width: 5 },
])(`resets montage border width via sync: $options`, async ({ options, width }) => {
  const args = ["-geometry", "1x1+0+0", "-tile", "1x1", "-bordercolor", "black", ...options,
    "xc:red", "-depth", "8", "ppm:-"];

  const files = new Map<string, Uint8Array>();
  let output: Uint8Array;
  {
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    output = result.stdoutBytes!;
  }
  const actual = decodeImage(output);
  expect([actual.width, actual.height]).toEqual([width, width]);
  const expected = new Uint8Array(width * width * 4);
  for (let i = 3; i < expected.length; i += 4) expected[i] = 255;
  expected[(Math.floor(width / 2) * width + Math.floor(width / 2)) * 4] = 255;
  expect(actual.data).toEqual(expected);
});
