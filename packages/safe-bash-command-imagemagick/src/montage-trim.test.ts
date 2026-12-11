import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";

import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

const font = existsSync("/System/Library/Fonts/Supplemental/Arial.ttf")
  ? "/System/Library/Fonts/Supplemental/Arial.ttf" : "DejaVu-Sans";

it.each([false, true])(`trims montage inputs before sizing tiles via sync: %s`, async (trim) => {
  const files = new Map<string, Uint8Array>();

  const pixels = new Uint8Array(3 * 3 * 4).fill(255);
  pixels.set([255, 0, 0, 255], 4 * 4);
  const bytes = await sharp(pixels, { raw: { width: 3, height: 3, channels: 4 } }).png().toBuffer();
  const options = trim ? ["-trim"] : [];
  files.set("a.png", bytes);

  const args = ["-geometry", "+0+0", ...options, "a.png", "png:-"];
  let output: Uint8Array;
  {
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    output = result.stdoutBytes!;
  }
  const actual = decodeImage(output);
  expect([actual.width, actual.height]).toEqual(trim ? [1, 1] : [3, 3]);
  expect(actual.data).toEqual(trim ? new Uint8Array([255, 0, 0, 255]) : pixels);
  const reference = spawnSync("magick", ["montage", "-font", font, ...args.slice(0, -2),
    ...Array.from(files.values(), bytes => `inline:data:image/png;base64,${Buffer.from(bytes).toString("base64")}`), "png:-"]);
  if (!reference.error) {
    expect(reference.status, reference.stderr.toString()).toBe(0);
    const native = decodeImage(reference.stdout);
    expect([actual.width, actual.height]).toEqual([native.width, native.height]);
    expect(actual.data).toEqual(native.data);
  }
});
