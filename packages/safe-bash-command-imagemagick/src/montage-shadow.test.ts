import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";

import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

const font = existsSync("/System/Library/Fonts/Supplemental/Arial.ttf")
  ? "/System/Library/Fonts/Supplemental/Arial.ttf" : "DejaVu-Sans";

it.each([[], ["-shadow"], ["+shadow"], ["-shadow", "+shadow"], ["+shadow", "-shadow"]].map(options => ({ options })))(`toggles montage shadows via sync: %j`, async ({ options }) => {
  const files = new Map<string, Uint8Array>();

  const pixels = new Uint8Array(3 * 3 * 4).fill(255);
  pixels.set([255, 0, 0, 255], 4 * 4);
  const bytes = await sharp(pixels, { raw: { width: 3, height: 3, channels: 4 } }).png().toBuffer();
  const shadow = options.at(-1) === "-shadow";
  files.set("a.png", bytes);

  const args = ["-geometry", "+0+0", ...options, "a.png", "png:-"];
  let output: Uint8Array;
  {
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    output = result.stdoutBytes!;
  }
  const actual = decodeImage(output);
  expect([actual.width, actual.height]).toEqual(shadow ? [7, 7] : [3, 3]);
  if (!shadow) expect(actual.data).toEqual(pixels);
  else {
    expect(Array.from(actual.data.slice((6 * 7 + 6) * 4))).toEqual([254, 254, 254, 255]);
    expect(Array.from(actual.data.slice((1 * 7 + 1) * 4, (1 * 7 + 2) * 4))).toEqual([255, 0, 0, 255]);
  }
  const reference = spawnSync("magick", ["montage", "-font", font, ...args.slice(0, -2),
    ...Array.from(files.values(), bytes => `inline:data:image/png;base64,${Buffer.from(bytes).toString("base64")}`), "png:-"]);
  if (!reference.error) {
    expect(reference.status, reference.stderr.toString()).toBe(0);
    const native = decodeImage(reference.stdout);
    expect([actual.width, actual.height]).toEqual([native.width, native.height]);
    expect(actual.data).toEqual(native.data);
  }
});
