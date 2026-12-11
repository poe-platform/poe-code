import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { PdfDocument, PdfFileSource, PdfRetainedDocument } from "../index.js";
import { PdfRawTextIndex } from "./raw-text-index.js";
import { streamRawTextChunks } from "./raw-text-stream.js";
import { PdfTextAccentNormalizer, transformTextGlyph } from "./text-glyphs.js";

for (const [fixture, expected] of [
  ["overlay", "कंपनी"], ["no-mark", "कपनी"], ["real-gap", "कं पनी"],
] as const) for (const mode of ["logical", "layout", "raw"] as const) {
  const bytes = readFileSync(new URL(`../fixtures/devanagari-${fixture}.pdf`, import.meta.url));
  it(`preserves ${fixture} word boundaries in buffered ${mode} text`, () => {
    expect(PdfDocument.load(bytes).extractText({ mode }).trim()).toBe(expected);
  });
  it(`preserves ${fixture} word boundaries in retained ${mode} text`, async () => {
    const glyphs = PdfDocument.load(bytes).getPage(0).getDisplayList().glyphs;
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    const storage = { fs, directory: "/scratch" };
    const index = await PdfRawTextIndex.create(glyphs, storage, { mode });
    try {
      const words: string[] = [];
      for await (const block of index.blocks()) for await (const line of block.lines()) for await (const word of line.words()) {
        let text = ""; for await (const part of word.text()) text += part; words.push(text);
      }
      expect(words.join(" ")).toBe(expected);
    } finally { await index.close(); }
    if (mode === "raw") {
      const decoder = new TextDecoder();
      let text = ""; for await (const chunk of streamRawTextChunks(glyphs, storage)) text += decoder.decode(chunk, { stream: true });
      text += decoder.decode();
      expect(text.trim()).toBe(expected);
    }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  });
  it(`preserves ${fixture} word boundaries when streaming a retained document in ${mode}`, async () => {
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/input.pdf", bytes);
    const storage = { fs, directory: "/scratch" };
    const source = await PdfFileSource.open(fs, "/input.pdf");
    const document = await PdfRetainedDocument.open(source, storage);
    try {
      for await (const page of document.pages()) {
        const chunks = mode === "raw" ? page.streamRawText(storage)
          : mode === "layout" ? page.streamLayoutText(storage) : page.streamLogicalText(storage);
        const decoder = new TextDecoder();
        let text = ""; for await (const chunk of chunks) text += decoder.decode(chunk, { stream: true });
        text += decoder.decode();
        expect(text.trim()).toBe(expected);
      }
    } finally { await document.close(); await source.close(); }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  });
}

it("keeps the base edge through multiple nonspacing marks without changing painted glyphs", () => {
  const bytes = readFileSync(new URL("../fixtures/devanagari-overlay.pdf", import.meta.url));
  const glyphs = PdfDocument.load(bytes).getPage(0).getDisplayList().glyphs;
  const original = structuredClone(glyphs);
  for (const transform of [undefined, [0, 1, -1, 0, 100, 0], [-1, 0, 0, -1, 100, 100], [0, -1, 1, 0, 0, 100]] as const) {
    const base = transformTextGlyph(glyphs[0]!, transform), mark = transformTextGlyph(glyphs[1]!, transform);
    const normalizer = new PdfTextAccentNormalizer();
    normalizer.push(base);
    for (const unicode of ["ं", "़"]) {
      const normalized = normalizer.push({ ...mark, unicode });
      expect(normalized.advanceWidth).toBeCloseTo(8.79);
      expect(normalized).toEqual({ ...mark, unicode, advanceWidth: normalized.advanceWidth });
    }
  }
  expect(glyphs).toEqual(original);
});

it("does not extend unrelated zero-width glyphs or marks outside the base", () => {
  const bytes = readFileSync(new URL("../fixtures/devanagari-overlay.pdf", import.meta.url));
  const [base, mark] = PdfDocument.load(bytes).getPage(0).getDisplayList().glyphs;
  for (const glyph of [
    { ...mark!, unicode: "." }, { ...mark!, actualText: "ं" }, { ...mark!, advanceWidth: 1 },
    transformTextGlyph(mark!, [1, 0, 0, 1, 30, 0]),
    transformTextGlyph(mark!, [1, 0, 0, 1, 0, 30]),
  ]) {
    const normalizer = new PdfTextAccentNormalizer(); normalizer.push(base!);
    expect(normalizer.push(glyph)).toBe(glyph);
  }
});
