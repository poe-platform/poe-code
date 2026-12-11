import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

it.each([
  { gravity: [], top: 2 },
  { gravity: ["-gravity", "Center"], top: 2 },
  { gravity: ["-gravity", "NorthWest"], top: 1 },
  { gravity: ["-gravity", "None"], top: 1 },
  { gravity: ["-gravity", "Forget"], top: 1 },
  { gravity: ["-gravity", "SouthEast"], top: 4 },
])(`positions unequal montage tiles via sync: $gravity`, async ({ gravity, top }) => {
  const files = new Map<string, Uint8Array>();

  for (const [name, width, height, background] of [["red.png", 2, 2, "red"], ["blue.png", 4, 1, "blue"]] as const) {
    const bytes = await sharp({ create: { width, height, channels: 3, background } }).png().toBuffer();
    files.set(name, bytes);

  }
  const options = ["-tile", "2x1", "-geometry", "4x4+1+1", ...gravity];
  const args = [...options, ...files.keys(), "png:-"];
  const result = runMontageCliSync(args, files);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  const actual = decodeImage(result.stdoutBytes!);
  expect([actual.width, actual.height]).toEqual([12, 6]);
  const expected = new Uint8Array(12 * 6 * 4).fill(255);
  for (let y = 1; y < 5; y++) for (let x = 1; x < 5; x++) expected.set([255, 0, 0, 255], (y * 12 + x) * 4);
  for (let x = 7; x < 11; x++) expected.set([0, 0, 255, 255], (top * 12 + x) * 4);
  expect(Buffer.from(actual.data).equals(expected)).toBe(true);

});
