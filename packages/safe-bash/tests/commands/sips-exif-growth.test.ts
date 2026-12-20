import assert from "node:assert/strict";
import { it } from "node:test";
import { readImageMetadata } from "@poe-code/image-ast/portable";
import { runSipsCli } from "../../src/commands/sips/index.js";
import fixtures from "../fixtures/sips-metadata-growth.json" with { type: "json" };

// Recorded 11 x 9 green images. Inspect IFD0 independently of property queries.
for (const format of ["png", "jpeg", "webp"] as const) {
  it(`bounds ${format} EXIF replacements through the published sips byte-map SDK`, async () => {
    const path = `/sample.${format}`;
    const original = Buffer.from(fixtures[format], "hex");
    const files = new Map<string, Uint8Array>([[path, original]]);
    let size: number | undefined, directory: number | undefined;
    for (let index = 0; index < 16; index++) {
      const value = `Studio${String(index).padStart(3, "0")}`;
      const result = await runSipsCli(["-s", "artist", value, path], files);
      assert.equal(result.exitCode, 0, result.stderr);
      const bytes = files.get(path)!, exif = readImageMetadata(bytes).exif!;
      const view = new DataView(exif.buffer, exif.byteOffset, exif.byteLength);
      assert.deepEqual([...exif.subarray(0, 4)], [73, 73, 42, 0]);
      const offset = view.getUint32(4, true), entry = offset + 2;
      assert.equal(view.getUint16(offset, true), 1);
      assert.equal(view.getUint16(entry, true), 315);
      assert.equal(view.getUint16(entry + 2, true), 2);
      assert.equal(view.getUint32(entry + 4, true), value.length + 1);
      const start = view.getUint32(entry + 8, true);
      assert.equal(new TextDecoder().decode(exif.subarray(start, start + value.length + 1)), `${value}\0`);
      assert.equal(view.getUint32(entry + 12, true), 0);
      size ??= bytes.length;
      directory ??= offset;
      assert.equal(bytes.length, size, `file size after update ${index}`);
      assert.equal(offset, directory, `IFD0 offset after update ${index}`);
      for (let previous = 0; previous < index; previous++) {
        assert.ok(!new TextDecoder().decode(exif).includes(`Studio${String(previous).padStart(3, "0")}`));
      }
      // Everything outside the inserted EXIF (and WebP VP8X) stays byte-identical.
      if (format === "png") {
        assert.deepEqual(bytes.subarray(0, 33), new Uint8Array(original.subarray(0, 33)));
        assert.deepEqual(bytes.subarray(33 + exif.length + 12), new Uint8Array(original.subarray(33)));
      } else if (format === "jpeg") {
        assert.deepEqual(bytes.subarray(0, 2), new Uint8Array(original.subarray(0, 2)));
        assert.deepEqual(bytes.subarray(2 + exif.length + 10), new Uint8Array(original.subarray(2)));
      } else {
        assert.deepEqual(bytes.subarray(30, original.length + 18), new Uint8Array(original.subarray(12)));
        assert.equal(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true), bytes.length - 8);
      }
    }
    assert.equal((await runSipsCli(["-d", "artist", path], files)).exitCode, 0);
    const serialized = new TextDecoder().decode(files.get(path)!);
    assert.ok(!serialized.includes("Studio"));
    assert.equal((await runSipsCli(["-g", "artist", path], files)).stdout, `${path}\n  artist: <nil>\n`);
  });
}
