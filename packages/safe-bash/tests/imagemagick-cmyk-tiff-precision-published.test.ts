import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createConvertCommand } from "../src/commands/imagemagick/index.js";

const inks = [
  0, 256, 257, 10001, 0,
  12345, 23456, 34567, 45678, 16384,
  32767, 32768, 32769, 40001, 32768,
  65534, 50003, 40004, 30005, 65535,
  255, 256, 257, 65535, 255
];

for (const depth of [8, 16])
for (const alpha of [false, true])
for (const endian of ["MSB", "LSB"]) {
  test(`bundled convert preserves CMYK TIFF samples (${depth}-bit, alpha=${alpha}, ${endian})`, async () => {
    const fs = createMemoryFuseFileSystem();
    const samples = inks.filter((_, i) => alpha || i % 5 !== 4)
      .map(value => depth === 8 ? Math.round(value / 257) : value);
    const source = Buffer.alloc(samples.length * depth / 8);
    samples.forEach((value, i) => {
      if (depth === 8) source[i] = value;
      else source.writeUInt16BE(value, i * 2);
    });
    try {
      await writeFuseFile(fs, "/in.raw", source);
      const stderr: Uint8Array[] = [];
      const coder = alpha ? "cmyka" : "cmyk";
      const result = await createConvertCommand().execute({
        command: "convert",
        args: ["-size", "5x1", "-depth", String(depth), "-endian", "MSB", `${coder}:/in.raw`,
          "-write", `${coder}:/control.raw`, "-endian", endian, "-compress", "None", "TIFF:/out.tiff"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/control.raw")), source);

      // Read the uncompressed TIFF directory and strip directly, without an image decoder.
      const tiff = await readFuseFile(fs, "/out.tiff");
      const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
      const little = endian === "LSB";
      assert.equal(view.getUint16(0), little ? 0x4949 : 0x4d4d);
      assert.equal(view.getUint16(2, little), 42);
      const ifd = view.getUint32(4, little), tags = new Map<number, number[]>();
      for (let i = 0; i < view.getUint16(ifd, little); i++) {
        const at = ifd + 2 + i * 12, type = view.getUint16(at + 2, little);
        if (type !== 3 && type !== 4) continue;
        const count = view.getUint32(at + 4, little), size = type === 3 ? 2 : 4;
        const offset = count * size <= 4 ? at + 8 : view.getUint32(at + 8, little);
        tags.set(view.getUint16(at, little), Array.from({ length: count }, (_, j) =>
          type === 3 ? view.getUint16(offset + j * size, little) : view.getUint32(offset + j * size, little)));
      }
      assert.deepEqual(tags.get(258), Array(alpha ? 5 : 4).fill(depth));
      assert.deepEqual(tags.get(259), [1]); // No compression.
      assert.deepEqual(tags.get(262), [5]); // Separated CMYK.
      assert.deepEqual(tags.get(277), [alpha ? 5 : 4]);
      assert.deepEqual(tags.get(284), [1]); // Chunky samples.
      if (alpha) assert.deepEqual(tags.get(338), [2]); // Unassociated alpha.
      assert.deepEqual(tags.get(279), [source.length]);
      assert.equal(tags.get(273)!.length, 1);
      const strip = tags.get(273)![0]!;
      const actual = samples.map((_, i) => depth === 8
        ? view.getUint8(strip + i) : view.getUint16(strip + i * 2, little));
      assert.deepEqual(actual, samples);
    } finally {
      await fs.destroy();
    }
  });
}
