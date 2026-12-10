import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { PdfDisplayList, PdfPlacedGlyph } from "../ast.js";
import { extractPageFromDisplayList } from "./text.js";
import { PdfRawTextIndex } from "./raw-text-index.js";

for (const mode of ["raw", "logical"] as const) for (const retained of [false, true]) {
  it(`does not add geometric separators beside preserved spaces (${mode}, retained=${retained})`, async () => {
    // Gaps on both sides of source whitespace must not create more spaces.
    // The final gap has no source whitespace and still needs a separator.
    const glyphs: PdfPlacedGlyph[] = [..."A  BC"].map((unicode, index) => {
      const x = index * 9;
      return { unicode, charCode: unicode.charCodeAt(0), bbox: [x, 80, x + 5, 90],
        baselineY: 80, advanceWidth: 5, matrix: [1, 0, 0, 1, x, 80], fontSize: 10,
        fontName: "Helvetica", color: { r: 0, g: 0, b: 0 } };
    });
    const options = { mode, preserveSpaces: true, wordBreakThreshold: 0.1 };
    if (!retained) {
      const display: PdfDisplayList = { pageIndex: 0, width: 200, height: 200, rotation: 0, glyphs, paths: [], images: [], operations: [], annotations: [] };
      expect(extractPageFromDisplayList(display, options).blocks.flatMap(block => block.lines.map(line => line.text))).toEqual(["A  B C"]);
    } else {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
      const index = await PdfRawTextIndex.create(glyphs, { fs: fs, directory: "/scratch" }, options);
      try {
        const words: string[] = [];
        for await (const block of index.blocks()) for await (const line of block.lines()) for await (const word of line.words()) {
          let text = ""; for await (const part of word.text()) text += part; words.push(text);
        }
        expect(words.join(" ")).toBe("A  B C");
      } finally { await index.close(); }
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    }
  });
}
