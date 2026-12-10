import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { PdfDisplayList, PdfPlacedGlyph } from "../ast.js";
import { PdfRawTextIndex } from "./raw-text-index.js";
import { extractPageFromDisplayList } from "./text.js";

function glyph(unicode: string, x: number, y: number, width = 80): PdfPlacedGlyph {
  return { unicode, charCode: 65, bbox: [x, y, x + width, y + 10], baselineY: y,
    advanceWidth: width, matrix: [1, 0, 0, 1, x, y], fontSize: 10, fontName: "Helvetica", color: { r: 0, g: 0, b: 0 } };
}

for (const rtl of [false, true]) for (const rows of [1, 3]) {
  it(`reads ${rows}-row ${rtl ? "RTL" : "LTR"} columns in page direction`, async () => {
    const left = rtl ? "ابجد 123" : "Left 123", right = rtl ? "هوزح 456" : "Right 456";
    const glyphs = Array.from({ length: rows }, (_, row) => [glyph(left, 20, 100 - row * 14), glyph(right, 220, 100 - row * 14)]).flat();
    const expected = (rtl ? [right, left] : [left, right]).flatMap(text => Array<string>(rows).fill(text));
    await check(glyphs, expected);
  });
}

it("orders disjoint RTL rows without reversing their vertical order", async () => {
  await check([glyph("ابجد", 20, 100), glyph("هوزح", 220, 100), glyph("طيكل", 20, 60), glyph("منسع", 220, 60)],
    ["هوزح", "ابجد", "منسع", "طيكل"]);
});

it("keeps visually ordered fragments together when joining justified RTL text", async () => {
  await check([glyph("ابجد", 20, 100), glyph("هوزح", 110, 100), glyph("طيكل منسع", 20, 86, 170)],
    ["ابجد هوزح", "طيكل منسع"]);
});

async function check(glyphs: PdfPlacedGlyph[], expected: string[]): Promise<void> {
  const display: PdfDisplayList = { pageIndex: 0, width: 400, height: 200, rotation: 0, glyphs, paths: [], images: [], operations: [], annotations: [] };
  expect(extractPageFromDisplayList(display, { mode: "logical" }).blocks.flatMap(block => block.lines.map(line => line.text))).toEqual(expected);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const index = await PdfRawTextIndex.create(glyphs, { fs: fs, directory: "/scratch" }, { mode: "logical" });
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
}
