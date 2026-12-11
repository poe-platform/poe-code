
import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

it.each([0, 90, -90, 180, "90x0", "90!"])(`rotates montage inputs before layout via sync: %s`, async angle => {
  const files = new Map<string, Uint8Array>();

  for (const color of ["red", "blue"]) {
    const bytes = await sharp({ create: { width: 2, height: 1, channels: 3, background: color } }).png().toBuffer();
    files.set(`${color}.png`, bytes);

  }
  const args = ["-geometry", "+0+0", "-tile", "2x1", "-rotate", String(angle), ...files.keys(), "png:-"];
  let output: Uint8Array;
  {
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    output = result.stdoutBytes!;
  }
  const actual = decodeImage(output);
  const width = Math.abs(Number.parseFloat(String(angle))) === 90 ? 2 : 4, height = 4 / width;
  expect([actual.width, actual.height]).toEqual([width, height]);
  const expected = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    expected.set(x < width / 2 ? [255, 0, 0, 255] : [0, 0, 255, 255], (y * width + x) * 4);
  }
  expect(actual.data).toEqual(expected);

});
