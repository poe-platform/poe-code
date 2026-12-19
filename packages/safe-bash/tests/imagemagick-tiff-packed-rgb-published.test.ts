import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";

// ImageMagick 7.1.2-37 reference pixels for P6 RGB [0,1,17,32,63,127,128,129,254,255,200,42].
// Strips contain unsigned RGB samples, MSB first, with zero padding at the row end.
const cases = [
  [1, "03e0", "000000ff000000ffffffffffffff00ff"],
  [4, "00124788ffc2", "000011ff224477ff8888ffffffcc22ff"],
  [8, "000111203f7f8081feffc82a", "000111ff203f7fff8081feffffc82aff"],
  [10, "00004110803f5fd80a06fefffc88a8", "000111ff203f7fff8081feffffc82aff"],
  [12, "0000101112023f47f7808818feffffc8c2a2", "000111ff203f7fff8081feffffc82aff"],
  [16, "00000101111120203f3f7f7f80808181fefeffffc8c82a2a", "000111ff203f7fff8081feffffc82aff"]
] as const;

for (const [depth, packed, rgba] of cases) {
  test(`bundled magick preserves ${depth}-bit packed RGB TIFF samples`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.pnm", Buffer.from("50360a3420310a3235350a000111203f7f8081feffc82a", "hex"));
      const stderr: Uint8Array[] = [];
      const result = await createMagickCommand().execute({
        command: "magick", args: ["/in.pnm", "-depth", String(depth), "/out.tiff"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() { assert.fail("unexpected stdout"); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");

      // Parse the directory and decode the strip independently of ImageMagick and image-ast.
      const bytes = await readFuseFile(fs, "/out.tiff");
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const little = bytes[0] === 73;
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
      assert.deepEqual(tags.get(256), [4]);
      assert.deepEqual(tags.get(257), [1]);
      assert.deepEqual(tags.get(258), [depth, depth, depth]);
      assert.deepEqual(tags.get(259), [1]); // Uncompressed.
      assert.deepEqual(tags.get(262), [2]); // RGB.
      assert.deepEqual(tags.get(277), [3]);
      assert.deepEqual(tags.get(284), [1]); // Interleaved RGB.
      assert.deepEqual(tags.get(279), [Math.ceil(4 * 3 * depth / 8)]);
      assert.equal(tags.get(273)!.length, 1);
      const offset = tags.get(273)![0]!;
      const strip = bytes.subarray(offset, offset + tags.get(279)![0]!);
      const expected = Buffer.from(packed, "hex");
      if (depth === 16 && little) expected.swap16();
      assert.deepEqual(Buffer.from(strip), expected);

      const pixels: number[] = [];
      for (let sample = 0; sample < 12; sample++) {
        let value = 0;
        if (depth === 16) value = view.getUint16(offset + sample * 2, little);
        else for (let bit = sample * depth; bit < (sample + 1) * depth; bit++) {
          value = value * 2 + ((strip[Math.floor(bit / 8)]! >>> (7 - bit % 8)) & 1);
        }
        pixels.push(Math.round(value * 255 / (2 ** depth - 1)));
        if (sample % 3 === 2) pixels.push(255);
      }
      assert.equal(Buffer.from(pixels).toString("hex"), rgba);
    } finally {
      await fs.destroy();
    }
  });
}
