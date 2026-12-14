import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import type { PdfPlacedGlyph } from "../ast.js";
import { extractPageFromDisplayList } from "./text.js";
import { PdfRawTextIndex } from "./raw-text-index.js";

for (const mode of ["logical", "layout"] as const) it(`${mode} ignores unmapped overlays without losing advancing glyph continuity`, async () => {
  const glyph = (unicode: string, x: number, advanceWidth: number): PdfPlacedGlyph => ({
    unicode, charCode: 65, bbox: [x, 10, x + advanceWidth, 20], baselineY: 10,
    advanceWidth, matrix: [1, 0, 0, 1, x, 10], fontSize: 10, fontName: "Helvetica", color: { r: 0, g: 0, b: 0 },
  });
  const glyphs = [glyph("A", 0, 12), glyph("", 2, 0), glyph("B", 12, 12), glyph("", 24, 4), glyph("C", 28, 12)];
  const expected = ["AB C"];
  const page = extractPageFromDisplayList({ pageIndex: 0, width: 100, height: 100, rotation: 0,
    glyphs, paths: [], images: [], operations: [], annotations: [] }, { mode });
  expect(page.blocks.flatMap(block => block.lines.map(line => line.text))).toEqual(expected);
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  const index = await PdfRawTextIndex.create(glyphs, { fs, directory: "/scratch" }, { mode });
  try {
    const lines: string[] = [];
    for await (const block of index.blocks()) for await (const line of block.lines()) {
      const words: string[] = [];
      for await (const word of line.words()) {
        let text = "";
        for await (const part of word.text()) text += part;
        words.push(text);
      }
      lines.push(words.join(" "));
    }
    expect(lines).toEqual(expected);
  } finally { await index.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  await fs.destroy();
});
