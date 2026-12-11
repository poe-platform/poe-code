import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference pixels for the 7x3 color edge.

it.each([
  { options: ["-channel", "R", "-resize", "4x3!"], row: "1b5a784e968cb6aaa0c1beb4" },
  { options: ["-channel", "R", "+channel", "-resize", "4x3!"], row: "1b51724e6f82b6a89bc1b8ae" },
  { options: ["-resize", "4x3!"], row: "1b51724e6f82b6a89bc1b8ae" },
  { options: ["-channel", "R", "-resize", "4x3!", "+channel"], row: "1b5a784e968cb6aaa0c1beb4" },
])(`resizes selected montage channels via sync: $options`, async ({ options, row }) => {
  const edge = [30, 80, 110, 40, 90, 120, 50, 100, 130, 160, 150, 140, 180, 170, 160, 185, 175, 165, 200, 190, 180];
  const input = new Uint8Array([...new TextEncoder().encode("P6\n7 3\n255\n"), ...edge, ...edge, ...edge]);
  const files = new Map([["/in.ppm", input]]);

  const args = ["/in.ppm", ...options, "-tile", "1x", "-geometry", "+0+0", "-depth", "8", "ppm:-"];
  let output: Uint8Array;
  {
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    output = result.stdoutBytes!;
  }
  const actual = decodeImage(output);
  expect([actual.width, actual.height]).toEqual([4, 3]);
  const rgb = Buffer.from(row.repeat(3), "hex");
  expect(actual.data).toEqual(new Uint8Array(Array.from({ length: 12 }, (_, pixel) => [...rgb.subarray(pixel * 3, pixel * 3 + 3), 255]).flat()));
});

it.each([
  { args: ["/out.ppm", "-channel"], error: "missing argument for -channel" },
  { args: ["-channel", "banana", "/out.ppm"], error: "unrecognized channel type 'banana'" },
])(`rejects invalid montage channel settings via sync: $args`, async ({ args, error }) => {
  const original = new TextEncoder().encode("existing output");
  const files = new Map([["/out.ppm", original]]);

  const argv = ["xc:red", ...args];
  const result = runMontageCliSync(argv, files);
  expect(result).toMatchObject({ exitCode: 1, stdout: "", stderr: `montage: ${error}\n` });
  expect(files.get("/out.ppm")).toEqual(original);
});
