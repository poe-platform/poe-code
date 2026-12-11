import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { decodePngImage, encodePngImage } from "@poe-code/image-ast";
import { runMagickCliSync } from "./index.js";

for (const coder of ["", "PNG24:", "PNG32:", "PNG48:", "PNG64:"])
for (const depth of [1, 2, 4, 8, 16])
for (const gray of [false, true])
for (const alphaOff of [false, true])
it(`sync: grayscale transparency ${coder} depth=${depth} gray=${gray} alphaOff=${alphaOff}`, async () => {
  const mid = depth === 1 ? 0 : depth < 8 ? 85 : 80;
  const dark = depth < 8 ? 0 : 40;
  const data = Uint8Array.of(255, 255, 255, 0, mid, mid, mid, 128, dark, dark, dark, 255);
  const input = encodePngImage({ width: 3, height: 1, data, format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true });
  const original = input.slice();
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const files = new Map([["/input.png", input]]);
  await writeFuseFile(fs, "/input.png", input);
  const argv = ["/input.png", ...(gray ? ["-colorspace", "Gray"] : []), ...(alphaOff ? ["-alpha", "off"] : []), "-define", "png:color-type=0", "-define", `png:bit-depth=${depth}`, `${coder}/out.png`];

  const result = runMagickCliSync(argv, files);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  const bytes = files.get("/out.png")!;
  expect(Array.from(bytes.slice(24, 26))).toEqual([depth, 0]);
  const decoded = decodePngImage(bytes);
  expect(Array.from(decoded.data)).toEqual([255, 255, 255, alphaOff ? 255 : 0, mid, mid, mid, 255, dark, dark, dark, 255]);
  expect(input).toEqual(original);
  expect(await readFuseFile(fs, "/input.png")).toEqual(original);
});
