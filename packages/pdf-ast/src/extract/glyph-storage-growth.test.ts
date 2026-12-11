import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import type { PdfPlacedGlyph } from "../ast.js";
import { PdfRawTextIndex } from "./raw-text-index.js";

it.each([2048, 4096, 8192, 16384])("bounds glyph backing I/O for %i distinct glyphs and a duplicate paint pass", async count => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  let reads = 0, writes = 0;
  const read = fs.read.bind(fs), write = fs.write!.bind(fs);
  fs.read = (...args) => { reads++; return read(...args); };
  fs.write = (...args) => { writes++; return write(...args); };
  function* glyphs(): Generator<PdfPlacedGlyph> {
    for (let pass = 0; pass < 2; pass++) for (let i = 0; i < count; i++) {
      const x = 20 + i % 64 * 5, y = 2000 - Math.floor(i / 64) * 12;
      const unicode = String.fromCharCode(65 + i % 26);
      yield { unicode, charCode: unicode.charCodeAt(0), bbox: [x, y, x + 5, y + 10],
        baselineY: y, advanceWidth: 5, matrix: [1, 0, 0, 1, x, y],
        fontSize: 10, fontName: "Helvetica", color: { r: 0, g: 0, b: 0 } };
    }
  }
  try {
    const index = await PdfRawTextIndex.create(glyphs(), { fs, directory: "/scratch" }, { mode: "layout", maxWorkingBytes: 5 * defaultStorageCacheBytes + 147456 });
    try {
      let output = "";
      for await (const part of index.layoutText()) output += part;
      const expected = Array.from({length: count / 64}, (_, row) =>
        Array.from({length: 64}, (_, column) => String.fromCharCode(65 + (row * 64 + column) % 26)).join("")).join("\n");
      expect(output).toBe(expected);
    } finally { await index.close(); }
    expect(reads + writes).toBeLessThan(count * 3);
    expect(writes).toBeLessThan(count);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  } finally { await fs.destroy(); }
});
