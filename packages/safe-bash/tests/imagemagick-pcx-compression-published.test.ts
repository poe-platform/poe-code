import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createConvertCommand, createMagickCommand } from "../src/commands/imagemagick/index.js";

// Read raw/RLE planes and palettes independently of ImageMagick's PCX decoder.
function pixels(bytes: Uint8Array, encoding: number): number[] {
  assert.deepEqual([...bytes.subarray(0, 3)], [10, 5, encoding]);
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(header.getUint16(8, true), 6);
  assert.equal(header.getUint16(10, true), 2);
  const bits = bytes[3]!, planes = bytes[65]!, stride = header.getUint16(66, true);
  assert.ok(bits === 1 || bits === 8);
  assert.ok(planes === 1 || planes === 3);
  assert.ok(stride >= Math.ceil(7 * bits / 8));
  const samples: number[] = [];
  let offset = 128;
  while (samples.length < stride * planes * 3) {
    assert.ok(offset < bytes.length, "truncated PCX raster");
    const value = bytes[offset++]!;
    if (encoding === 1 && value >= 192) {
      assert.ok((value & 63) > 0 && offset < bytes.length);
      samples.push(...Array<number>(value & 63).fill(bytes[offset++]!));
    } else samples.push(value);
  }
  assert.equal(samples.length, stride * planes * 3);
  const palette = planes === 1 && bits === 8 ? bytes.subarray(offset + 1) : bytes.subarray(16, 64);
  if (planes === 1 && bits === 8) {
    assert.equal(bytes[offset], 12);
    assert.equal(palette.length, 768);
  } else assert.equal(offset, bytes.length);
  const rgb: number[] = [];
  for (let y = 0; y < 3; y++) for (let x = 0; x < 7; x++) {
    if (planes === 3) {
      assert.equal(bits, 8);
      for (let channel = 0; channel < 3; channel++) rgb.push(samples[(y * planes + channel) * stride + x]!);
    } else {
      const index = bits === 8 ? samples[y * stride + x]!
        : (samples[y * stride + Math.floor(x / 8)]! >> (7 - x % 8)) & 1;
      rgb.push(...palette.subarray(index * 3, index * 3 + 3));
    }
  }
  return rgb;
}

test("bundled ImageMagick honors PCX None compression and retains default/explicit RLE", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const kind of ["rgb", "gray", "bilevel"]) {
      const channels = kind === "rgb" ? 3 : 1;
      const input = Uint8Array.from({ length: 21 * channels }, (_, index) => {
        if (kind === "bilevel") return index % 2;
        if (kind === "gray") return (29 * index) % 256;
        const i = Math.floor(index / 3);
        return [(47 * i + 17) % 256, (31 * i + 93) % 256, (79 * i + 7) % 256][index % 3]!;
      });
      const expected = kind === "rgb" ? [...input] : [...input].flatMap(value => Array<number>(3).fill(kind === "bilevel" ? value * 255 : value));
      await writeFuseFile(fs, "/in.pam", Buffer.concat([
        Buffer.from(`P7\nWIDTH 7\nHEIGHT 3\nDEPTH ${channels}\nMAXVAL ${kind === "bilevel" ? 1 : 255}\nTUPLTYPE ${kind === "rgb" ? "RGB" : kind === "gray" ? "GRAYSCALE" : "BLACKANDWHITE"}\nENDHDR\n`), input
      ]));
      // Both aliases share one renderer; cover its matrix once and smoke-test convert.
      for (const compression of ["default", "None", "RLE", "reset", "convert"]) {
        let stderr = "";
        const command = compression === "convert" ? createConvertCommand() : createMagickCommand();
        const args = compression === "default" ? [] : compression === "reset" ? ["-compress", "None", "+compress"]
          : ["-compress", compression === "convert" ? "None" : compression];
        const result = await command.execute({
          command: command.name, args: ["/in.pam", ...args, "/out.pcx"], fs, cwd: "/", env: {},
          signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
          stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, `${kind}/${compression}: ${stderr}`);
        assert.equal(stderr, "");
        assert.deepEqual(pixels(await readFuseFile(fs, "/out.pcx"), compression === "None" || compression === "convert" ? 0 : 1), expected, `${kind}/${compression}`);
      }
    }
  } finally { await fs.destroy(); }
});
