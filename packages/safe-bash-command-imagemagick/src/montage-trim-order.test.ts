import { decodeImage } from "@poe-code/image-ast";

import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

it.each([
  { inputs: ["in.ppm", "-trim"], width: 2, height: 1, pixels: [0, 0], warnings: 0 },
  { inputs: ["-trim", "in.ppm"], width: 2, height: 1, pixels: [0, 0], warnings: 0 },
  { inputs: ["in.ppm", "-trim", "-trim"], width: 1, height: 1, pixels: [255], warnings: 1 },
  { inputs: ["in.ppm", "-trim", "-trim", "-trim"], width: 1, height: 1, pixels: [255], warnings: 2 },
  { inputs: ["in.ppm", "-scale", "4x2!", "-trim"], width: 2, height: 2, pixels: [170, 170, 170, 170], warnings: 0 },
  { inputs: ["in.ppm", "-trim", "-scale", "4x2!"], width: 4, height: 2, pixels: Array(8).fill(0), warnings: 0 },
  { inputs: ["(", "in.ppm", "-trim", ")", "(", "in.ppm", ")", "-gravity", "northwest"], width: 6, height: 3,
    pixels: [0, 0, 255, 255, 255, 255, 255, 255, 255, 0, 0, 255, 255, 255, 255, 255, 255, 255], warnings: 0 }
])(`runs montage trims in order via sync: $inputs`, async ({ inputs, width, height, pixels, warnings }) => {
  const bytes = Buffer.concat([Buffer.from("P6\n4 3\n255\n"), Uint8Array.from(
    Array.from({ length: 12 }, (_, index) => Array(3).fill(index === 5 || index === 6 ? 0 : 255)).flat()
  )]);
  const files = new Map([["in.ppm", bytes]]);

  const args = [...inputs, "-tile", "x1", "-geometry", "+0+0", "-depth", "8", "ppm:-"];
  let output: Uint8Array;
  let diagnostic: string;
  {
    const result = runMontageCliSync(args, files);
    expect(result.exitCode).toBe(0);
    output = result.stdoutBytes!;
    diagnostic = result.stderr;
  }
  const actual = decodeImage(output);
  expect([actual.width, actual.height]).toEqual([width, height]);
  expect(actual.data).toEqual(Uint8Array.from(pixels.flatMap(value => [value, value, value, 255])));
  expect(diagnostic).toBe("montage: geometry does not contain image 'in.ppm'\n".repeat(warnings));
});
