import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createConvertCommand, createMagickCommand } from "../src/commands/imagemagick/index.js";

const hidden = [255, 0, 0, 0, 0, 255, 0, 0, 0, 0, 255, 0, 17, 33, 49, 0, 255, 255, 255, 0, 0, 0, 0, 0];
const transparentPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAYAAACddGYaAAAAHUlEQVR4nGP8z8DAwAglGAUVDRne3TvHwMjIyAAAUqoGAiQoufsAAAAASUVORK5CYII=", "base64");

// Recorded ImageMagick 7.1.2-35/38 behavior: binary alpha uses hidden black;
// quantizing partial alpha uses hidden white. Inspect stored PLTE/tRNS bytes.
for (const mode of ["transparent", "binary", "partial", "opaque"] as const) {
  const width = mode === "transparent" ? 3 : 17, height = mode === "transparent" ? 2 : 13;
  const pixels = mode === "transparent" ? hidden : Array.from({ length: width * height }, (_, pixel) => {
    const j = (3 * (pixel % width) + 5 * Math.floor(pixel / width)) % 16;
    return [(19 + 27 * j) % 256, (31 + 13 * j) % 256, (59 + 21 * j) % 256,
      mode === "binary" ? 255 * (j % 2) : mode === "partial" ? [0, 85, 170, 255][j % 4]! : 255];
  }).flat();
  const pam = Buffer.concat([Buffer.from(`P7\nWIDTH ${width}\nHEIGHT ${height}\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n`), Buffer.from(pixels)]);
  const inputs = mode === "transparent" ? [
    { command: "magick", create: createMagickCommand, path: "/in.pam", bytes: pam },
    { command: "magick", create: createMagickCommand, path: "/in.png", bytes: transparentPng },
    { command: "convert", create: createConvertCommand, path: "/in.pam", bytes: pam },
  ] : [{ command: "magick", create: createMagickCommand, path: "/in.pam", bytes: pam }];
  for (const input of inputs) test(`bundled ${input.command} writes ${mode} PNG8 palette from ${input.path}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, input.path, input.bytes);
      const stderr: Uint8Array[] = [];
      const result = await input.create().execute({
        command: input.command, args: [input.path, "PNG8:/out.png"], fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() { assert.fail("unexpected stdout"); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, input.path)), input.bytes);
      const output = Buffer.from(await readFuseFile(fs, "/out.png"));
      assert.equal(output.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
      const chunks = new Map<string, Buffer>(), idat: Buffer[] = [];
      for (let at = 8; at < output.length;) {
        const length = output.readUInt32BE(at), name = output.toString("ascii", at + 4, at + 8);
        const bytes = output.subarray(at + 8, at + 8 + length);
        chunks.set(name, bytes);
        if (name === "IDAT") idat.push(bytes);
        at += length + 12;
      }
      assert.equal(chunks.get("IHDR")!.readUInt32BE(0), width);
      assert.equal(chunks.get("IHDR")!.readUInt32BE(4), height);
      assert.deepEqual([...chunks.get("IHDR")!.subarray(8)], [8, 3, 0, 0, 0]);
      const palette = chunks.get("PLTE")!, alpha = chunks.get("tRNS");
      if (mode === "transparent") {
        assert.deepEqual([...palette], [0, 0, 0]);
        assert.deepEqual([...alpha!], [0]);
        // With one black entry all six pixel indices must decode as zero.
        const rows = inflateSync(Buffer.concat(idat));
        assert.equal(rows.length, (width + 1) * height);
        for (let y = 0; y < height; y++) {
          assert.ok(rows[y * (width + 1)]! <= 4);
          assert.deepEqual([...rows.subarray(y * (width + 1) + 1, (y + 1) * (width + 1))], [0, 0, 0]);
        }
      } else {
        const colors: string[] = [];
        for (let i = 0; i < palette.length / 3; i++) {
          const rgb = [...palette.subarray(i * 3, i * 3 + 3)];
          if ((alpha?.[i] ?? 255) === 255) colors.push(rgb.join(","));
          else assert.deepEqual([...rgb, alpha![i]], mode === "partial" ? [255, 255, 255, 0] : [0, 0, 0, 0]);
        }
        const expected = new Set<string>();
        for (let i = 0; i < pixels.length; i += 4) if (pixels[i + 3]! >= 128) expected.add(pixels.slice(i, i + 3).join(","));
        assert.equal(colors.length, expected.size);
        assert.deepEqual(new Set(colors), expected);
        if (mode === "opaque") assert.equal(alpha, undefined);
        else assert.equal([...alpha!].filter(value => value === 0).length, 1);
      }
    } finally { await fs.destroy(); }
  });
}
