import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { PdfDisplayList } from "../ast.js";
import { PdfDocument } from "../index.js";
import { readFileSync } from "node:fs";
import { extractPageFromDisplayList, formatExtractedPageText } from "./text.js";
import { PdfRawTextIndex } from "./raw-text-index.js";
import { PdfTextAccentNormalizer, transformTextGlyph } from "./text-glyphs.js";
import { streamRawTextChunks } from "./raw-text-stream.js";

const source = readFileSync(new URL("../../../safe-bash-command-pdftotext/src/fixtures/overlaid-acute.pdf", import.meta.url));
for (const spaced of [false, true]) for (const mode of ["logical", "layout", "raw"] as const) {
  it(`extracts ${spaced ? "spacing" : "overlaid"} acute in ${mode} buffered and streaming text`, async () => {
    const original = PdfDocument.load(source).getPage(0).getDisplayList();
    const display: PdfDisplayList = { ...original, glyphs: original.glyphs.map((g, i) => !spaced || i < 4 ? g : {
      ...g, matrix: [g.matrix[0], g.matrix[1], g.matrix[2], g.matrix[3], g.matrix[4] + 7.7856, g.matrix[5]],
      bbox: [g.bbox[0] + 7.7856, g.bbox[1], g.bbox[2] + 7.7856, g.bbox[3]],
    }) };
    const expected = spaced ? "Mede ´cins" : "Mede\u0301cins";
    const page = extractPageFromDisplayList(display, { mode });
    expect(formatExtractedPageText(page, { mode }).trim()).toBe(expected);
    if (!spaced) expect(page.blocks[0]!.lines[0]!.words[0]!.bbox).toEqual([200, 398.56, 233.71280000000002, 405.76]);
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    const storage = { fs: fs, directory: "/scratch" };
    const index = await PdfRawTextIndex.create(display.glyphs, storage, { mode });
    try {
      const words: string[] = [];
      for await (const block of index.blocks()) for await (const line of block.lines()) for await (const word of line.words()) {
        let text = ""; for await (const part of word.text()) text += part; words.push(text);
        if (!spaced) expect(word.bbox).toEqual([200, 398.56, 233.71280000000002, 405.76]);
      }
      expect(words.join(" ")).toBe(expected);
    } finally { await index.close(); }
    if (mode === "raw") {
      let text = ""; for await (const chunk of streamRawTextChunks(display.glyphs, storage)) text += new TextDecoder().decode(chunk);
      expect(text.trim()).toBe(expected);
    }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  });
}

it("preserves explicit replacements, existing combining marks, and unrelated overprints", () => {
  const glyphs = PdfDocument.load(source).getPage(0).getDisplayList().glyphs;
  const base = glyphs[3]!, accent = glyphs[4]!;
  for (const [first, second] of [
    [base, { ...accent, unicode: "\u0301" }],
    [base, { ...accent, actualText: "´" }],
    [{ ...base, actualText: "e" }, accent],
    [{ ...base, unicode: " " }, accent],
    [{ ...base, unicode: "א" }, { ...accent, unicode: "\u05b0" }],
    [base, { ...accent, matrix: [8, 0, 0, 8, accent.matrix[4], 410] as const }],
  ]) {
    const normalizer = new PdfTextAccentNormalizer(); normalizer.push(first!);
    expect(normalizer.push(second!)).toBe(second);
  }
  for (const transform of [[0, 1, -1, 0, 800, 0], [-1, 0, 0, -1, 800, 800], [0, -1, 1, 0, 0, 800]] as const) {
    const normalizer = new PdfTextAccentNormalizer();
    const letter = transformTextGlyph(base, transform), mark = transformTextGlyph(accent, transform);
    normalizer.push(letter);
    expect(normalizer.push(mark)).toMatchObject({ unicode: "\u0301", bbox: letter.bbox, baselineY: letter.baselineY });
  }
});
