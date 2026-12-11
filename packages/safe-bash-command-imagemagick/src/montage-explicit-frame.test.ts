import { readFileSync } from "node:fs";

import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI recorded references.
const references = JSON.parse(readFileSync(new URL("./fixtures/montage-explicit-frame-native.json", import.meta.url), "utf8"));

it.each([
  { options: ["-frame", "2x2+1+1"], border: 2 },
  { options: ["-frame", "3"], border: 3 },
  ...[1, 2, 4, 5, 6, 8, 10, 15].map(border => ({ options: ["-frame", String(border)], border })),
  { options: ["-frame", "5x5"], border: 5 },
  { options: ["-frame", "5x5+0"], border: 5 },
  { options: ["-frame", "5x5+2"], border: 5 },
  { options: ["-frame", "5x5+0+0"], border: 5 },
  { options: ["-frame", "5x5+2+2"], border: 5 },
  { options: ["-frame", "2x3+1+1"], border: 3 },
  { options: ["+frame"], border: 0 },
  { options: ["-mode", "Frame", "+shadow", "-frame", "2x2+1+1"], border: 2 },
  { options: ["-frame", "2x2+1+1", "-mode", "Unframe"], border: 0 },
  { options: ["-frame", "2x2+1+1", "+frame"], border: 0 },
  { options: ["+frame", "-frame", "2x2+1+1"], border: 2 }
])(`renders montage frames via sync: %j`, async ({ options, border }) => {
  const files = new Map<string, Uint8Array>();

  const pixels = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255]);
  const bytes = await sharp(pixels, { raw: { width: 2, height: 1, channels: 4 } }).png().toBuffer();
  files.set("a.png", bytes);

  const args = ["-geometry", "+0+0", ...options, "a.png", "png:-"];
  let output: Uint8Array;
  {
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    output = result.stdoutBytes!;
  }
  const actual = decodeImage(output);
  expect([actual.width, actual.height]).toEqual([2 + border * 2, 1 + border * 2]);
  if (options[0] === "-frame" && Number(options[1]) >= 4) {
    for (const channel of actual.data.slice(0, 3)) expect(Math.abs(channel - 210)).toBeLessThanOrEqual(1);
  }
  const left = options.includes("2x3+1+1") ? 2 : border;
  const offset = (border * actual.width + left) * 4;
  expect(actual.data.slice(offset, offset + 8)).toEqual(pixels);
  const native = decodeImage(Buffer.from(references[options.join(" ")], "base64"));
    expect([actual.width, actual.height]).toEqual([native.width, native.height]);
    let maximumError = 0;
    for (let i = 0; i < actual.data.length; i++) maximumError = Math.max(maximumError, Math.abs(actual.data[i]! - native.data[i]!));
    expect(maximumError).toBeLessThanOrEqual(2);
});

it("reports a missing montage frame argument", () => {
  expect(runMontageCliSync(["-frame"], new Map())).toMatchObject({ exitCode: 1, stderr: "montage: missing argument for -frame\n" });
});
