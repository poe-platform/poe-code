import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { formatBidiText, textDirectionBalance } from "./bidi-text.js";
import { extractPageFromDisplayList, formatExtractedPageText } from "./text.js";
import type { PdfDisplayList, PdfPlacedGlyph } from "../ast.js";
import { streamBidiText } from "./bidi-text-stream.js";

// Visual strings and expected Poppler-compatible logical runs. Digits and
// punctuation must keep their order within the surrounding directional runs.
const cases = [
  { visual: "ﺔﻴﺑﺮﻌﻟا 123 Latin", lr: false, logical: "\u202b\u202a 123 Latin\u202cاﻟﻌﺮﺑﻴﺔ\u202c" },
  { visual: "Latin 123 ﺔﻴﺑﺮﻌﻟا", lr: true, logical: "Latin 123 \u202bاﻟﻌﺮﺑﻴﺔ\u202c" },
  { visual: "ﺔﻴﺑﺮﻌﻟا (12.34) ﺔﻴﺑﺮﻌﻟا", lr: false, logical: "\u202bاﻟﻌﺮﺑﻴﺔ )\u202a (12.34\u202cاﻟﻌﺮﺑﻴﺔ\u202c" },
  { visual: "ﺔﻴﺑﺮﻌﻟا ١٢٣ ﺔﻴﺑﺮﻌﻟا", lr: false, logical: "\u202bاﻟﻌﺮﺑﻴﺔ \u202a ١٢٣\u202cاﻟﻌﺮﺑﻴﺔ\u202c" },
  { visual: "Latin QA 226", lr: false, logical: "\u202b\u202aLatin QA 226\u202c\u202c" },
  { visual: "Latin QA 226", lr: true, logical: "Latin QA 226" },
  { visual: "בא𞤀", lr: true, logical: "\u202b𞤀אב\u202c" },
];
for (const { visual, lr, logical } of cases) {
  it(`orders mixed runs with page direction ${lr ? "LTR" : "RTL"}: ${visual}`, async () => {
    expect(formatBidiText(visual, lr)).toBe(logical);
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    // Every UTF-8 byte arrives separately, including supplementary characters.
    async function* input() { for (const byte of new TextEncoder().encode(visual)) yield new Uint8Array([byte]); }
    const output: Uint8Array[] = [];
    for await (const bytes of streamBidiText(input(), { fs: fs, directory: "/scratch" }, lr, false, { chunkBytes: 8 })) {
      expect(bytes.length).toBeLessThanOrEqual(8); output.push(bytes.slice());
    }
    expect(Buffer.concat(output).toString()).toBe(logical);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  });
}
it("excludes digits and neutral characters from the primary direction vote", () => {
  expect(textDirectionBalance("12345 ١٢٣٤٥ () اب A")).toBe(-1);
});
it.each(["return", "abort", "budget"])("retires RTL scratch after %s", async outcome => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const controller = new AbortController(); let closed = false;
  async function* input() { try { yield new TextEncoder().encode("اب".repeat(5000)); } finally { closed = true; } }
  const stream = streamBidiText(input(), { fs: fs, directory: "/scratch" }, false, false,
    { signal: controller.signal, ...(outcome === "budget" ? { maxWorkingBytes: 0 } : {}) });
  if (outcome === "budget") await expect(stream.next()).rejects.toMatchObject({ code: "E_LIMIT" });
  else {
    await stream.next();
    if (outcome === "abort") { const reason = new Error("stop"); controller.abort(reason); await expect(stream.next()).rejects.toBe(reason); }
    else await stream.return();
  }
  expect(closed).toBe(true); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
it("streams a long RTL run across backing pages without splitting code points", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const visual = "اب𞤀".repeat(1200);
  async function* input() { yield new TextEncoder().encode(visual); }
  const output: Uint8Array[] = [];
  for await (const bytes of streamBidiText(input(), { fs: fs, directory: "/scratch" }, false, false, { chunkBytes: 32 })) {
    expect(bytes.length).toBeLessThanOrEqual(32); output.push(bytes.slice());
  }
  expect(Buffer.concat(output).toString()).toBe("\u202b" + Array.from(visual).reverse().join("") + "\u202c");
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("rejoins Latin hyphens before embedding lines on an RTL page", () => {
  const glyph = (unicode: string, y: number): PdfPlacedGlyph => ({
    unicode, charCode: 65, bbox: [0, y, 100, y + 10], baselineY: y,
    advanceWidth: 100, matrix: [1, 0, 0, 1, 0, y], fontSize: 10, fontName: "Courier", color: { r: 0, g: 0, b: 0 },
  });
  const display: PdfDisplayList = { pageIndex: 0, width: 300, height: 200, rotation: 0,
    glyphs: [glyph("ﺔﻴﺑﺮﻌﻟا".repeat(4), 100), glyph("hyphen-", 50), glyph("ation", 35)], paths: [], images: [], operations: [], annotations: [] };
  const page = extractPageFromDisplayList(display, { mode: "logical" });
  expect(formatExtractedPageText(page, { mode: "logical" })).toContain("\u202b\u202ahyphenation\u202c\u202c");
});

it.each([1, 7, 2048])("keeps explicit layout padding outside split bidi segments (chunk %s)", async size => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const segments = ["ﺔﻴﺑﺮﻌﻟا  123 ﺔﻴﺑﺮﻌﻟا", "اب𞤀".repeat(1200)];
  async function* input() {
    for (const segment of segments) {
      yield { text: "   ", separator: true };
      const characters = Array.from(segment);
      for (let i = 0; i < characters.length; i += size) yield { text: characters.slice(i, i + size).join(""), separator: false };
    }
  }
  const output: Uint8Array[] = [];
  for await (const bytes of streamBidiText(input(), { fs: fs, directory: "/scratch" }, false, false, { chunkBytes: 32 })) {
    expect(bytes.length).toBeLessThanOrEqual(32); output.push(bytes.slice());
  }
  expect(Buffer.concat(output).toString()).toBe(segments.map(text => "   " + formatBidiText(text, false)).join(""));
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
