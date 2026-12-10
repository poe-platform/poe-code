import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "../document.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfRawTextIndex, type PdfRawTextGlyph } from "./raw-text-index.js";
import { streamHtmlPageText } from "./html-text-stream.js";

it.each([false, true])("preserves tagged TOC column geometry (XML=%s)", async xml => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input.pdf", new Uint8Array(readFileSync(new URL("../fixtures/pdfjs-tagged-toc.pdf", import.meta.url))));
  const storage = { fs: fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input.pdf");
  const document = await PdfRetainedDocument.open(source, storage);
  try {
    for await (const page of document.pages()) {
      if (page.index) break;
      const { mediaBox } = await page.attributes();
      const index = await page.indexText(storage, { mode: "logical", preserveSpaces: true, retainFontNames: true });
      try {
        let output = "";
        for await (const part of streamHtmlPageText(document, page, index, storage, { xml, height: mediaBox[3], zoom: 1.5 })) output += part;
        if (xml) {
          expect(output).toContain('top="637" left="130" width="19"');
          expect(output).toContain('top="637" left="165" width="84"');
        } else {
          expect(output).toContain('top:637px;left:130px;');
          expect(output).toContain('top:637px;left:165px;');
        }
        expect(output).toContain('>Mathematics</a>');
        expect(output).not.toContain('>2.1 Mathematics</a>');
        let flowing = "";
        for await (const part of streamHtmlPageText(document, page, index, storage, { flowing: true, height: mediaBox[3] })) flowing += part;
        expect(flowing).toContain('>2.1 Mathematics</a>');
      } finally { await index.close(); }
    }
  } finally { await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

for (const mode of ["raw", "logical"] as const) for (const xml of [false, true]) it(`preserves style boundaries inside words and across lines (${mode}, XML=${xml})`, async () => {
  const original = PdfDocument.create(); original.addPage([200, 200]);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input.pdf", original.save());
  const storage = { fs: fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input.pdf");
  const document = await PdfRetainedDocument.open(source, storage);
  const glyph = (unicode: string, x: number, fontName: string, fontSize = 12, red = 0): PdfRawTextGlyph => ({
    unicode, fontName, fontSize, charCode: 65, bbox: [x, 100, x + 6, 100 + fontSize], baselineY: 100,
    advanceWidth: 6, matrix: [1, 0, 0, 1, x, 100], color: { r: red, g: 0, b: 0 }
  });
  try {
    for await (const page of document.pages()) {
      const index = await PdfRawTextIndex.create([
        glyph("A", 10, "Helvetica-Bold"), glyph("B", 16, "Courier"), glyph("C", 22, "Courier", 10),
        glyph("D", 28, "Courier", 10, 1), glyph("E", 38, "Courier", 10, 1)
      ], storage, { mode, retainFontNames: true });
      try {
        const words: string[] = [];
        for await (const block of index.blocks()) for await (const line of block.lines()) for await (const word of line.words()) {
          let text = ""; for await (const part of word.text()) text += part; words.push(text);
        }
        expect(words).toEqual(["ABCD", "E"]);
        let layout = ""; for await (const part of index.layoutText()) layout += part;
        expect(layout.trim()).toBe("ABCD E");
        let output = "";
        for await (const part of streamHtmlPageText(document, page, index, storage, { xml, height: 200 })) output += part;
        if (xml) {
          expect(output).toContain('<fontspec id="1" size="12" family="Courier" color="#000000"/>');
          expect(output).toContain('<fontspec id="2" size="10" family="Courier" color="#000000"/>');
          expect(output).toContain('<fontspec id="3" size="10" family="Courier" color="#ff0000"/>');
          expect(output).toContain('<text top="88" left="10" width="6" height="12" font="0"><b>A</b></text>');
          expect(output).toContain('<text top="88" left="16" width="6" height="12" font="1">B</text>');
          expect(output).toContain('<text top="90" left="22" width="6" height="10" font="2">C</text>');
          expect(output).toContain('<text top="90" left="28" width="6" height="10" font="3">D</text>');
          expect(output).toContain('<text top="90" left="38" width="6" height="10" font="3">E</text>');
        } else {
          expect(output).toContain('.ft01{font-size:12px;font-family:"Courier";color:#000000;}');
          expect(output).toContain('.ft02{font-size:10px;font-family:"Courier";color:#000000;}');
          expect(output).toContain('.ft03{font-size:10px;font-family:"Courier";color:#ff0000;}');
          expect(output).toContain('left:10px;white-space:pre;margin:0;" class="ft00"><b>A</b></p>');
          expect(output).toContain('left:16px;white-space:pre;margin:0;" class="ft01">B</p>');
          expect(output).toContain('left:22px;white-space:pre;margin:0;" class="ft02">C</p>');
          expect(output).toContain('left:28px;white-space:pre;margin:0;" class="ft03">D</p>');
          expect(output).toContain('left:38px;white-space:pre;margin:0;" class="ft03">E</p>');
        }
      } finally { await index.close(); }
    }
  } finally { await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
