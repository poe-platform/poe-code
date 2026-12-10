import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { PdfDisplayList, PdfPlacedGlyph } from "../ast.js";
import { extractPageFromDisplayList } from "./text.js";
import { PdfRawTextIndex } from "./raw-text-index.js";

function glyph(unicode: string, x: number, advanceWidth = 5): PdfPlacedGlyph {
  return { unicode, charCode: 65, bbox: [x, 100, x + advanceWidth, 110], baselineY: 100,
    advanceWidth, matrix: [1, 0, 0, 1, x, 100], fontSize: 10, fontName: "Helvetica", color: { r: 0, g: 0, b: 0 } };
}

for (const mode of ["logical", "layout"] as const) {
  for (const omitted of [glyph("", 15, 10), { ...glyph("", 15, 10), actualText: "" }]) {
    it(`uses unmapped geometry without bridging real columns (${mode}, ActualText=${omitted.actualText !== undefined})`, async () => {
      const glyphs = [glyph("", 0), glyph("A", 10), omitted, glyph("B", 25), glyph("", 30), glyph("C", 60), glyph("", 65)];
      const display: PdfDisplayList = { pageIndex: 0, width: 100, height: 200, rotation: 0, glyphs, paths: [], images: [], operations: [], annotations: [] };
      const expected = omitted.actualText === undefined ? ["A B", "C"] : ["A", "B", "C"];
      expect(extractPageFromDisplayList(display, { mode }).blocks.flatMap(block => block.lines.map(line => line.text))).toEqual(expected);
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
      const index = await PdfRawTextIndex.create(glyphs, { fs: fs, directory: "/scratch" }, { mode });
      try {
        const lines: string[] = [];
        for await (const block of index.blocks()) for await (const line of block.lines()) {
          const words: string[] = [];
          for await (const word of line.words()) {
            let text = ""; for await (const part of word.text()) text += part;
            words.push(text);
          }
          lines.push(words.join(" "));
        }
        expect(lines).toEqual(expected);
      } finally { await index.close(); }
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    });
  }
}
