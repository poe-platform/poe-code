import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import type { PdfPlacedGlyph } from "../ast.js";
import { PdfRawTextIndex } from "./raw-text-index.js";

it.each([0, 0.125])("bounds backing IO as dense table glyph counts grow (column jitter=%s)", async jitter => {
  const measurements = [];
  for (const count of [256, 512, 1024, 2048]) {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    let reads = 0, writes = 0;
    const read = fs.read.bind(fs), write = fs.write!.bind(fs);
    fs.read = (...args) => { reads++; return read(...args); };
    fs.write = (...args) => { writes++; return write(...args); };
    function* glyphs(): Generator<PdfPlacedGlyph> {
      // Column-major painting forces geometric ordering across the whole table.
      for (let column = 0; column < 16; column++) for (let row = 0; row < count / 16; row++) {
        const x = column * 20 + row % 7 * jitter, y = 1000 - row * 12;
        yield { unicode: String(column % 10), charCode: 48 + column % 10,
          bbox: [x, y, x + 5, y + 10], baselineY: y, advanceWidth: 5,
          matrix: [1, 0, 0, 1, x, y], fontSize: 10, fontName: "Helvetica",
          color: { r: 0, g: 0, b: 0 } };
      }
    }
    const index = await PdfRawTextIndex.create(glyphs(), { fs, directory: "/scratch" }, { mode: "layout" });
    try {
      let text = "";
      for await (const chunk of index.layoutText()) text += chunk;
      expect(text).toBe((Array.from({ length: 16 }, (_, i) => String(i % 10)).join("   ") + "\n").repeat(count / 16).trimEnd());
    } finally { await index.close(); await fs.destroy?.(); }
    measurements.push({ count, reads, writes });
  }
  // Compact records move the cache-fit boundary. Compare growth after both
  // inputs spill; the absolute per-glyph bounds below still cover every size.
  expect(measurements.at(-1)!.reads).toBeLessThan(measurements.at(-2)!.reads * 3 + 256);
  for (const { count, reads, writes } of measurements) {
    expect(reads).toBeLessThan(count * 8);
    expect(writes).toBeLessThan(count * 2);
  }
});
