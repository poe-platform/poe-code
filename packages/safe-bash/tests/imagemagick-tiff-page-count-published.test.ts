import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";
import cases from "./fixtures/imagemagick-tiff-page-count.json" with { type: "json" };

// Recorded ImageMagick 7.1.2-35 outputs. Read tag 297 itself, not an inferred frame index.
for (const fixture of cases) {
  test(`bundled ImageMagick preserves TIFF PageNumber totals: ${fixture.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let reserved = 0, stderr = "";
    try {
      for (const [path, hex] of Object.entries(fixture.files)) {
        await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
      }
      const result = await createMagickCommand().execute({
        command: "magick", args: fixture.args, fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(5000), stdin: (async function* () {})(),
        stdout: { async write() { assert.fail("Unexpected stdout"); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.equal(reserved, 0);
      const names = (await readFuseDirectory(fs, "/")).map(entry => "/" + new TextDecoder().decode(entry.name));
      assert.deepEqual(names.sort(), [...Object.keys(fixture.files), ...Object.keys(fixture.outputs)].sort());
      for (const [path, expected] of Object.entries(fixture.outputs)) {
        const bytes = await readFuseFile(fs, path);
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const little = bytes[0] === 73;
        assert.equal(view.getUint16(2, little), 42);
        let directory = view.getUint32(4, little);
        for (const page of expected) {
          assert.ok(directory > 0);
          const count = view.getUint16(directory, little);
          const tags = new Map<number, number[]>();
          for (let index = 0; index < count; index++) {
            const at = directory + 2 + index * 12;
            const tag = view.getUint16(at, little), type = view.getUint16(at + 2, little);
            if (type !== 3 && type !== 4) continue;
            const length = view.getUint32(at + 4, little), size = type === 3 ? 2 : 4;
            const start = length * size <= 4 ? at + 8 : view.getUint32(at + 8, little);
            tags.set(tag, Array.from({ length }, (_, i) => type === 3
              ? view.getUint16(start + i * size, little) : view.getUint32(start + i * size, little)));
            if (tag === 297) { assert.equal(type, 3); assert.equal(length, 2); }
          }
          assert.deepEqual(tags.get(297), page.pageNumber);
          assert.deepEqual(tags.get(256), [page.width]);
          assert.deepEqual(tags.get(257), [page.height]);
          assert.deepEqual(tags.get(259), [1]); // Uncompressed RGB8 strips.
          assert.deepEqual(tags.get(262), [2]);
          assert.deepEqual(tags.get(258), [8, 8, 8]);
          const pixels = Buffer.concat(tags.get(273)!.map((start, i) => bytes.subarray(start, start + tags.get(279)![i]!)));
          assert.equal(pixels.toString("hex"), page.rgb);
          directory = view.getUint32(directory + 2 + count * 12, little);
        }
        assert.equal(directory, 0);
      }
      for (const [path, hex] of Object.entries(fixture.files)) {
        assert.equal(Buffer.from(await readFuseFile(fs, path)).toString("hex"), hex);
      }
    } finally { await fs.destroy(); }
  });
}
