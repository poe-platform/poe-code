import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

for (const geometry of [[], ["-geometry", "+0+0"]])
it.each([
  { count: 1, columns: 1, rows: 1, tile: [] },
  { count: 2, columns: 2, rows: 1, tile: [] },
  { count: 3, columns: 3, rows: 1, tile: [] },
  { count: 4, columns: 2, rows: 2, tile: [] },
  { count: 5, columns: 3, rows: 2, tile: [] },
  { count: 6, columns: 3, rows: 2, tile: [] },
  { count: 7, columns: 4, rows: 2, tile: [] },
  { count: 8, columns: 4, rows: 2, tile: [] },
  { count: 9, columns: 3, rows: 3, tile: [] },
  { count: 3, columns: 2, rows: 2, tile: ["-tile", "2x"] },
  { count: 3, columns: 2, rows: 2, tile: ["-tile", "x2"] },
  { count: 2, columns: 2, rows: 1, tile: ["-tile", "2x1"] },
])(`lays out $count montage tiles via sync with ${geometry}: $tile`, async ({ count, columns, rows, tile }) => {
  const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: "red" } }).png().toBuffer();
  const files = new Map([["input.png", bytes]]);

  const options = [...geometry, ...tile];
  const args = [...options, ...Array<string>(count).fill("input.png"), "png:-"];
  const result = runMontageCliSync(args, files);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  const actual = decodeImage(result.stdoutBytes!);
  const cellWidth = geometry.length ? 2 : 128, cellHeight = geometry.length ? 2 : 126;
  const width = columns * cellWidth, height = rows * cellHeight;
  expect([actual.width, actual.height]).toEqual([width, height]);
  const expected = new Uint8Array(width * height * 4).fill(255);
  for (let i = 0; i < count; i++) {
    const left = (i % columns) * cellWidth + (cellWidth - 2) / 2;
    const top = Math.floor(i / columns) * cellHeight + (cellHeight - 2) / 2;
    for (let y = top; y < top + 2; y++) for (let x = left; x < left + 2; x++) expected.set([255, 0, 0, 255], (y * width + x) * 4);
  }
  expect(Buffer.from(actual.data).equals(expected)).toBe(true);

});
