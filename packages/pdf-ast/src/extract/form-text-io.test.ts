import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import type { PdfPlacedGlyph } from "../ast.js";
import { PdfRawTextIndex } from "./raw-text-index.js";

it("bounds duplicate-index traffic across form pages without changing layout", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  let reads = 0, writes = 0;
  const read = fs.read.bind(fs), write = fs.write!.bind(fs);
  fs.read = (...args) => { reads++; return read(...args); };
  fs.write = (...args) => { writes++; return write(...args); };
  try {
    for (let page = 0; page < 3; page++) {
      const glyphs: PdfPlacedGlyph[] = [];
      const lines: string[] = [];
      for (let row = 0; row < 32; row++) {
        let line = "";
        for (let column = 0; column < 64; column++) {
          const unicode = String.fromCharCode(65 + (row * 7 + column + page) % 26);
          const x = 20 + column * 5, y = 750 - row * 12;
          line += unicode;
          glyphs.push({ unicode, charCode: unicode.charCodeAt(0),
            bbox: [x, y, x + 5, y + 10], baselineY: y, advanceWidth: 5,
            matrix: [1, 0, 0, 1, x, y], fontSize: 10, fontName: "Helvetica",
            color: { r: 0, g: 0, b: 0 } });
        }
        lines.push(line);
      }
      // A later paint pass repeats text long after the small index cache fills.
      const index = await PdfRawTextIndex.create([...glyphs, ...glyphs], { fs, directory: "/scratch" }, { mode: "layout", maxWorkingBytes: 5 * defaultStorageCacheBytes + 147456 });
      try {
        let output = "";
        for await (const chunk of index.layoutText()) output += chunk;
        expect(output).toBe(lines.join("\n"));
      } finally { await index.close(); }
    }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    expect(reads).toBeLessThan(6000);
    expect(writes).toBeLessThan(2000);
  } finally { await fs.destroy?.(); }
});
