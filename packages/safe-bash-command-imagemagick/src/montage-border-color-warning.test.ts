import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

it.each([
  { colors: ["black", "banana"], blue: 0, warning: true },
  { colors: ["black", "blue", "banana"], blue: 0, warning: true },
  { colors: ["black", "blue"], blue: 255, warning: false },
  { colors: ["black", "banana", "blue"], blue: 255, warning: true },
])(`renders montage borders after invalid colors via sync: $colors`, async ({ colors, blue, warning }) => {
  const args = ["-geometry", "1x1+0+0", "-tile", "1x1", "-border", "1",
    ...colors.flatMap(color => ["-bordercolor", color]), "xc:red", "ppm:-"];

  const expectedStderr = warning ? "montage: unrecognized color `banana'\n" : "";
  let output: Uint8Array;
  {
    const files = new Map<string, Uint8Array>();
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: expectedStderr });
    output = result.stdoutBytes!;
  }
  const actual = decodeImage(output);
  expect([actual.width, actual.height]).toEqual([3, 3]);
  // Native ImageMagick 7: an unrecognized color resets the border to opaque black.
  expect(actual.data).toEqual(new Uint8Array(Array.from({ length: 9 }, (_, pixel) =>
    pixel === 4 ? [255, 0, 0, 255] : [0, 0, blue, 255]).flat()));
});

it.each([
  { options: ["-bordercolor", "NoSuchColor"], warning: true },
  { options: ["-quiet", "-bordercolor", "NoSuchColor"], warning: false },
  { options: ["+quiet", "-bordercolor", "NoSuchColor"], warning: true },
  { options: ["-quiet"], warning: false },
  { options: [], warning: false },
  { options: ["-quiet", "+quiet", "-bordercolor", "NoSuchColor"], warning: true },
  { options: ["+quiet", "-quiet", "-bordercolor", "NoSuchColor"], warning: false },
])(`preserves formatted montage output with quiet options via sync: $options`, async ({ options, warning }) => {
  const args = ["xc:red", "xc:blue", "-tile", "2x1", "-geometry", "+0+0", ...options, "-format", "%w", "info:"];

  const expected = { exitCode: 0, stdout: "2", stderr: warning ? "montage: unrecognized color `NoSuchColor'\n" : "" };
  {
    const files = new Map<string, Uint8Array>();
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject(expected);
  }
});
