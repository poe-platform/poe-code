import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { PdfDisplayList, PdfPlacedGlyph } from "../ast.js";
import { PdfRawTextIndex } from "./raw-text-index.js";
import { extractPageFromDisplayList, formatExtractedPageText } from "./text.js";
import { streamLogicalTextChunks } from "./logical-text-stream.js";

for (const retained of [false, true]) {
  for (const spacing of [24, 50]) {
    it(`reads paragraph bands with ${spacing}pt gaps (retained=${retained})`, async () => {
      const glyphs: PdfPlacedGlyph[] = [];
      const bands: string[][][] = [];
      let top = 700;
      for (let band = 0; band < 3; band++) {
        const columns: string[][] = [[], []];
        for (let row = 0; row < 3; row++) for (let column = 0; column < 2; column++) {
          // Unequal first block lengths and offset baselines leave a common
          // blank band, without requiring identical columns or aligned rows.
          if (band === 0 && row === 2 && column === 0) continue;
          const unicode = `${band}:${column}:${row}`, x = 52 + column * 259, y = top - row * 13 - column * 2;
          columns[column]!.push(unicode);
          glyphs.push({ unicode, charCode: 65, bbox: [x, y, x + 80, y + 11], baselineY: y,
            advanceWidth: 80, matrix: [1, 0, 0, 1, x, y], fontSize: 11, fontName: "Helvetica", color: { r: 0, g: 0, b: 0 } });
        }
        bands.push(columns);
        top -= 26 + spacing;
      }
      const expected = spacing === 50 ? bands.flat(2) : [0, 1].flatMap(column => bands.flatMap(band => band[column]!));
      let output: string;
      if (!retained) {
        const display: PdfDisplayList = { pageIndex: 0, width: 612, height: 792, rotation: 0, glyphs, paths: [], images: [], operations: [], annotations: [] };
        output = formatExtractedPageText(extractPageFromDisplayList(display, { mode: "logical" }));
      } else {
        const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
        const index = await PdfRawTextIndex.create(glyphs, { fs: fs, directory: "/scratch" }, { mode: "logical", pageWidth: 612 });
        output = "";
        try { for await (const chunk of streamLogicalTextChunks(index)) output += new TextDecoder().decode(chunk); }
        finally { await index.close(); }
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      }
      expect(output.split("\n").filter(Boolean)).toEqual(expected);
    });
  }
}
