import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import sharp from "../src/image-ast.js";

test("bundled image SDK preserves PCX alpha in buffer and retained output", async () => {
  const pixels = Uint8Array.from({ length: 7 * 3 * 4 }, (_, index) => {
    const i = Math.floor(index / 4);
    return [(47 * i + 17) % 256, (31 * i + 93) % 256, (79 * i + 7) % 256, (43 * i) % 256][index % 4]!;
  });
  const fs = createMemoryFuseFileSystem();
  try {
    const input = sharp(pixels, { raw: { width: 7, height: 3, channels: 4 }, filesystem: fs });
    const buffer = await input.clone().toFormat("pcx").toBuffer({ resolveWithObject: true });
    const info = await input.toFile("/out.pcx");
    assert.equal(buffer.info.channels, 4);
    assert.equal(info.channels, 4);
    assert.deepEqual(await readFuseFile(fs, "/out.pcx"), new Uint8Array(buffer.data));

    // Read planes independently of the product PCX decoder, including row padding.
    const bytes = buffer.data;
    assert.deepEqual([...bytes.subarray(0, 4)], [10, 5, 1, 8]);
    assert.equal(bytes[65], 4);
    const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    assert.equal(header.getUint16(8, true), 6);
    assert.equal(header.getUint16(10, true), 2);
    const stride = header.getUint16(66, true);
    assert.ok(stride >= 7);
    const samples: number[] = [];
    for (let offset = 128; offset < bytes.length;) {
      const code = bytes[offset++]!;
      if (code < 192) samples.push(code);
      else samples.push(...Array<number>(code & 63).fill(bytes[offset++]!));
    }
    assert.equal(samples.length, stride * 4 * 3);
    const actual: number[] = [];
    for (let y = 0; y < 3; y++) for (let x = 0; x < 7; x++) for (let channel = 0; channel < 4; channel++) {
      actual.push(samples[(y * 4 + channel) * stride + x]!);
    }
    assert.deepEqual(actual, [...pixels]);
  } finally {
    await fs.destroy();
  }
});
