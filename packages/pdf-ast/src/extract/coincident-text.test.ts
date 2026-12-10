import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { PdfDisplayList, PdfPlacedGlyph } from "../ast.js";
import { extractPageFromDisplayList } from "./text.js";
import { PdfRawTextIndex } from "./raw-text-index.js";
import type { PdfTextGlyph } from "./stored-text-glyphs.js";

function glyph(unicode: string, x = 10, y = 100): PdfPlacedGlyph {
  return { unicode, charCode: 65, bbox: [x, y, x + 5, y + 10], baselineY: y,
    advanceWidth: 5, matrix: [1, 0, 0, 1, x, y], fontSize: 10, fontName: "Helvetica", color: { r: 0, g: 0, b: 0 } };
}

for (const mode of ["logical", "layout", "raw"] as const) it(`keeps distinct geometry and text after the bounded duplicate cache fills (${mode})`, async () => {
  const unique = Array.from({ length: 70 }, (_, i) => glyph("A", 10 + i * 10));
  unique.push(glyph("B"), { ...glyph("A"), fontSize: 20 }, { ...glyph("A"), matrix: [0, 1, -1, 0, 10, 100] }, glyph("A", 10.02));
  const glyphs = [...unique, ...unique.map(g => ({ ...g, renderMode: 7 as const, matrix: [g.matrix[0], g.matrix[1], g.matrix[2], g.matrix[3], g.matrix[4] - 0.006, g.matrix[5]] as const }))];
  const display: PdfDisplayList = { pageIndex: 0, width: 800, height: 200, rotation: 0, glyphs, paths: [], images: [], operations: [], annotations: [] };
  const buffered = extractPageFromDisplayList(display, { mode }).blocks.flatMap(b => b.lines.flatMap(l => l.words.flatMap(w => w.glyphs)));
  expect(buffered).toHaveLength(unique.length * (mode === "raw" ? 2 : 1));
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const index = await PdfRawTextIndex.create(glyphs, { fs: fs, directory: "/scratch" }, { mode, maxWorkingBytes: mode === "logical" ? 409600 : mode === "layout" ? 327680 : 81920 });
  try {
    let text = "";
    for await (const block of index.blocks()) for await (const line of block.lines()) for await (const word of line.words()) for await (const part of word.text()) text += part;
    expect(text.length).toBe(buffered.length);
    expect(text.split("B").length - 1).toBe(mode === "raw" ? 2 : 1);
  } finally { await index.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("compares full stored Unicode, preserving distinct suffixes and ActualText", async () => {
  const text = "x".repeat(2050) + "\ud83d\ude00", other = text + "y";
  const bytes = new Uint8Array(text.length * 2 + 2), view = new DataView(bytes.buffer);
  view.setUint16(0, 0xfeff);
  for (let i = 0; i < text.length; i++) view.setUint16(i * 2 + 2, text.charCodeAt(i));
  const stored: PdfTextGlyph = { ...glyph("xx"), storedActualText: { position: 0, byteLength: bytes.length, storage: {
    allocate() { throw new Error("read only"); }, async write() { throw new Error("read only"); },
    async read(at, length) { expect(length).toBeLessThanOrEqual(4096); return bytes.slice(at, at + length); },
  } } };
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const index = await PdfRawTextIndex.create([stored, glyph(other), { ...glyph("encoded"), actualText: text }], { fs: fs, directory: "/scratch" }, { mode: "layout" });
  try {
    let output = "";
    for await (const block of index.blocks()) for await (const line of block.lines()) for await (const word of line.words()) for await (const part of word.text()) output += part;
    expect([text + other, other + text]).toContain(output);
  } finally { await index.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
