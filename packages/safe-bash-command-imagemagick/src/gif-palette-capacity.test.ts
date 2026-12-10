import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast/portable";

import { runConvertCli, runConvertCliSync } from "./index.js";

for (const mode of ["retained", "async", "sync"] as const) {
  for (const white of [false, true]) {
    it.each([254, 255, 256])(`preserves exact GIF colors, mode=${mode}, white=${white}, colors=%i`, async count => {
      const data = Uint8Array.from({ length: count * 4 }, (_, i) => i % 4 === 3 ? 255 : i % 4 === 2 ? Math.floor(i / 4) : 128);
      if (white) data.set([255, 255, 255, 255]);
      const source = sharp(data, { raw: { width: count, height: 1, channels: 4 } }).png().toBufferSync();
      const before = source.slice();
      let bytes: Uint8Array;
      if (mode === "retained") {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/input.png", source);
        await sharp("/input.png", { filesystem: fs }).gif().toFile("/output.gif");
        bytes = await readFuseFile(fs, "/output.gif");
        expect(await readFuseFile(fs, "/input.png")).toEqual(before);
      } else {
        const image = sharp(source).gif();
        bytes = mode === "async" ? await image.toBuffer() : image.toBufferSync();
      }
      expect(decodeImage(bytes).data).toEqual(data);
      expect(source).toEqual(before);
    });
  }
}

// The reported libpng fixture, with only tRNS removed for the opaque control.
const input = readFileSync(new URL("../../image-ast/src/fixtures/palette-8-tRNS.png", import.meta.url));
const chunks = [input.subarray(0, 8)];
for (let at = 8; at < input.length;) {
  const end = at + input.readUInt32BE(at) + 12;
  if (input.toString("ascii", at + 4, at + 8) !== "tRNS") chunks.push(input.subarray(at, end));
  at = end;
}
const opaque = Buffer.concat(chunks);
const binary = decodeImage(input).data;
for (let at = 3; at < binary.length; at += 4) binary[at] = binary[at]! < 128 ? 0 : 255;
const transparentInput = sharp(binary, { raw: { width: 256, height: 1, channels: 4 } }).png().toBufferSync();

for (const mode of ["retained", "async", "sync"] as const) {
  for (const transparent of [false, true]) {
    it.each([255, 256])(`converts the libpng palette without losing GIF colors, mode=${mode}, transparent=${transparent}, width=%i`, async width => {
      const source = transparent ? transparentInput : opaque;
      const before = Uint8Array.from(source);
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      await writeFuseFile(fs, "/input.png", source);
      const files = new Map([["/input.png", source as Uint8Array]]);
      const args = ["/input.png", ...(width === 255 ? ["-crop", "255x1+0+0", "+repage"] : []), "/output.gif"];
      const result = mode === "retained" ? await runConvertCli(args, { filesystem: fs, cwd: "/" })
        : mode === "async" ? await runConvertCli(args, files) : runConvertCliSync(args, files);
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe("");
      const bytes = mode === "retained" ? await readFuseFile(fs, "/output.gif") : files.get("/output.gif")!;
      const actual = decodeImage(bytes).data;
      const expected = decodeImage(source).data.subarray(0, width * 4);
      for (let at = 0; at < expected.length; at += 4) {
        const alpha = expected[at + 3]! < 128 ? 0 : 255;
        expect(actual[at + 3]).toBe(alpha);
        if (alpha) expect(actual.subarray(at, at + 3)).toEqual(expected.subarray(at, at + 3));
      }
      expect(Uint8Array.from(source)).toEqual(before);
      expect(await readFuseFile(fs, "/input.png")).toEqual(before);
    });
  }
}
