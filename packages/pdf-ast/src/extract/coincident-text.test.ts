import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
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

it("preserves exact collision chains after the duplicate spill table grows", async () => {
  // The first two strings have the same full 32-bit hash. Every string below
  // shares its cache bucket at this geometry, forcing dirty-head eviction.
  const strings = ["]P4,<$\\-", "i6XS<(e'", "bucket1461", "bucket1663", "bucket3153", "bucket3311",
    "bucket4493", "bucket7272", "bucket10009", "bucket10100", "bucket11288", "bucket13390"];
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  function* input() {
    for (const text of strings) yield glyph(text);
    for (let i = 0; i < 5000; i++) yield glyph("X", 10 + i % 64 * 10, 1000 - Math.floor(i / 64) * 12);
    for (const text of [...strings, ...[...strings].reverse()]) yield glyph(text);
  }
  const index = await PdfRawTextIndex.create(input(),
    { fs, directory: "/scratch" }, { mode: "layout", maxWorkingBytes: 5 * defaultStorageCacheBytes + 147456 });
  try {
    let text = "";
    for await (const block of index.blocks()) for await (const line of block.lines()) for await (const word of line.words()) for await (const part of word.text()) text += part;
    expect(text.length).toBe(strings.join("").length + 5000);
    for (const value of strings) expect(text.split(value)).toHaveLength(2);
  } finally { await index.close(); await fs.destroy?.(); }
});

for (const mode of ["logical", "layout", "raw"] as const) it(`keeps distinct geometry and text after the bounded duplicate cache fills (${mode})`, async () => {
  const unique = Array.from({ length: 70 }, (_, i) => glyph("A", 10 + i * 10));
  unique.push(glyph("B"), { ...glyph("A"), fontSize: 20 }, { ...glyph("A"), matrix: [0, 1, -1, 0, 10, 100] }, glyph("A", 10.02));
  const glyphs = [...unique, ...unique.map(g => ({ ...g, renderMode: 7 as const, matrix: [g.matrix[0], g.matrix[1], g.matrix[2], g.matrix[3], g.matrix[4] - 0.006, g.matrix[5]] as const }))];
  const display: PdfDisplayList = { pageIndex: 0, width: 800, height: 200, rotation: 0, glyphs, paths: [], images: [], operations: [], annotations: [] };
  const buffered = extractPageFromDisplayList(display, { mode }).blocks.flatMap(b => b.lines.flatMap(l => l.words.flatMap(w => w.glyphs)));
  expect(buffered).toHaveLength(unique.length * (mode === "raw" ? 2 : 1));
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const index = await PdfRawTextIndex.create(glyphs, { fs: fs, directory: "/scratch" }, { mode, maxWorkingBytes: mode === "logical" ? 4 * defaultStorageCacheBytes + 344064 : mode === "layout" ? 5 * defaultStorageCacheBytes + 147456 : defaultStorageCacheBytes + 16384 });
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

it("keeps normalized combining sequences in backing instead of the decoded prefix", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const marks = "\u0301".repeat(5000);
  try {
    const index = await PdfRawTextIndex.create([glyph("a"), { ...glyph(marks, 12), advanceWidth: 0 }],
      { fs, directory: "/scratch" }, { mode: "layout", maxWorkingBytes: 5 * defaultStorageCacheBytes + 147456 });
    try {
      let text = "";
      for await (const block of index.blocks()) for await (const line of block.lines()) for await (const word of line.words()) for await (const part of word.text()) text += part;
      expect(text).toBe("a" + marks);
    } finally { await index.close(); }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  } finally { await fs.destroy(); }
});
