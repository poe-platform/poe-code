import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

it.each([
  { mode: ["Frame"], tile: "2x1", extra: [], width: 80, height: 42 },
  { mode: ["Frame", "Unframe"], tile: "2x1", extra: [], width: 16, height: 8 },
  { mode: ["Frame"], tile: "1x2", extra: ["-mattecolor", "#5588bb", "-background", "none"], width: 42, height: 84 },
  { mode: ["Frame"], tile: "2x1", extra: ["-bordercolor", "lime"], width: 80, height: 42 },
])(`renders montage modes via sync: $mode $tile $extra`, async ({ mode, tile, extra, width, height }) => {
  const files = new Map<string, Uint8Array>();

  for (const [name, w, h, background] of [["red.png", 2, 2, "red"], ["blue.png", 4, 1, "blue"]] as const) {
    const bytes = await sharp({ create: { width: w, height: h, channels: 3, background } }).png().toBuffer();
    files.set(name, bytes);

  }
  const options = ["-tile", tile, ...extra, "-geometry", "4x4+2+2", ...mode.flatMap(value => ["-mode", value])];
  const args = [...options, ...files.keys(), "png:-"];
  const result = runMontageCliSync(args, files);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  const actual = decodeImage(result.stdoutBytes!);
  expect([actual.width, actual.height]).toEqual([width, height]);
  if (mode.at(-1) === "Frame" && !extra.length) {
    // Normalize quantum samples instead of the PNG decoder's high-byte preview.
    const pixels = actual.data16 ? Uint8Array.from(actual.data16, value => Math.round(value / 257)) : actual.data;
    for (const [x, y, color] of [[2, 2, 210], [2, 5, 221], [5, 5, 189], [35, 5, 100]] as const)
      expect(Array.from(pixels.slice((y * width + x) * 4, (y * width + x) * 4 + 4))).toEqual([color, color, color, 255]);
  }

});

it.each([
  { options: ["-frame", "3", "-tile", "2x1"], width: 250, height: 130 },
  { options: ["-frame", "5", "-tile", "1x2"], width: 174, height: 194 },
  { options: ["-tile", "2x1"], width: 238, height: 124 },
  { options: ["-frame", "3", "-tile", "2x1", "-shadow"], width: 254, height: 134 },
])(`packs mixed-size framed tiles via sync: $options`, async ({ options, width, height }) => {
  const files = new Map<string, Uint8Array>();

  for (const [name, w, h, background] of [["red.png", 70, 46, "red"], ["blue.png", 160, 120, "blue"]] as const) {
    const bytes = await sharp({ create: { width: w, height: h, channels: 3, background } }).png().toBuffer();
    files.set(name, bytes);

  }
  const args = [...options, "-geometry", "+2+2", ...files.keys(), "png:-"];
  const result = runMontageCliSync(args, files);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  const actual = decodeImage(result.stdoutBytes!);
  expect([actual.width, actual.height]).toEqual([width, height]);

});
