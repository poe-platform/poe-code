import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, dictGet, dictSet, renderDisplayListToBitmap } from "../index.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { readStoredPath } from "../content/stored-path.js";
import { streamHtmlPageText } from "../extract/html-text-stream.js";

// PDF.js test/pdfs/openoffice.pdf at 9e2f31c8438ce32e38c4ef686c4698778315e708.
const fixture = readFileSync(new URL("../fixtures/pdfjs-openoffice.pdf", import.meta.url));

it.each(["named", "named-fl", "differences", "unicode-fi", "unicode-zx"])("extracts named MacRoman ligatures with %s precedence", async control => {
  const doc = PdfDocument.load(fixture), page = doc.getPage(0);
  const resources = doc.cos.resolveDict(dictGet(page.pageDict, "Resources"))!;
  const fonts = doc.cos.resolveDict(dictGet(resources, "Font"))!;
  const font = doc.cos.resolveDict(fonts.entries[0]!.value)!;
  if (control === "named-fl") page.setRawContentStream(`BT /${fonts.entries[0]!.key.decoded} 20 Tf 10 20 Td <DF> Tj ET`);
  const reference = page.evaluateDisplayList();
  if (control === "differences") dictSet(font, "Encoding", cosDict({ BaseEncoding: cosName("MacRomanEncoding"), Differences: cosArray([cosNumber(222), cosName("fi")]) }));
  if (control.startsWith("unicode-")) dictSet(font, "ToUnicode", doc.cos.allocateObject(cosStream(new TextEncoder().encode(`1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfchar <DE> <${control === "unicode-fi" ? "FB01" : "005A0058"}> endbfchar`))));
  const expected = control === "named-fl" ? "fl" : control === "unicode-fi" ? "Proﬁle" : control === "unicode-zx" ? "ProZXle" : "Profile";
  const bytes = control === "named" ? fixture : doc.save();
  const loaded = PdfDocument.load(bytes), display = loaded.getPage(0).evaluateDisplayList();
  for (const mode of ["logical", "layout", "raw"] as const) expect(loaded.extractText({ mode })).toContain(expected);
  expect(display.glyphs.map(({ unicode: _unicode, ...geometry }) => geometry)).toEqual(reference.glyphs.map(({ unicode: _unicode, ...geometry }) => geometry));
  expect(renderDisplayListToBitmap(display, { dpi: 72 }).data).toEqual(renderDisplayListToBitmap(reference, { dpi: 72 }).data);

  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input.pdf", bytes);
  const storage = { fs: fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input.pdf");
  const retained = await PdfRetainedDocument.open(source, storage);
  const backing = new PagedStorage({ fs: fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 2);
  try {
    const retainedPage = (await retained.pages().next()).value!;
    let i = 0;
    for await (const event of retainedPage.evaluateSteps(storage, { imageStorage: backing })) {
      if (event.operation.kind !== "glyph") continue;
      const actual = event.operation.value, expectedGlyph = display.glyphs[i++]!;
      expect(actual.unicode).toBe(expectedGlyph.unicode);
      expect(actual.charCode).toBe(expectedGlyph.charCode);
      expect(actual.advanceWidth).toBe(expectedGlyph.advanceWidth);
      expect(actual.bbox).toEqual(expectedGlyph.bbox);
      if (actual.outline?.storedSegments) {
        const segments = [];
        for await (const segment of readStoredPath(actual.outline.storedSegments)) segments.push(segment);
        expect(segments).toEqual(expectedGlyph.outline!.segments);
      }
    }
    expect(i).toBe(display.glyphs.length);
    for (const mode of ["logical", "layout", "raw"] as const) {
      const index = await retainedPage.indexText(storage, { mode, retainFontNames: true });
      try {
        const words = [];
        for await (const block of index.blocks()) for await (const line of block.lines()) for await (const word of line.words()) {
          let text = ""; for await (const part of word.text()) text += part; words.push(text);
        }
        expect(words).toContain(expected);
        for (const xml of [false, true]) {
          let html = "";
          for await (const part of streamHtmlPageText(retained, retainedPage, index, storage, { xml, zoom: 1, height: 50 })) html += part;
          expect(html).toContain(expected);
        }
      } finally { await index.close(); }
    }
  } finally { await backing.close(); await retained.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each([
  ["MacRomanEncoding", "DEDFBB", "fiflª"],
  ["StandardEncoding", "AEAFE3", "fiflª"],
  ["MacExpertEncoding", "565758595A", "fffiflffiffl"],
])("decodes semantic ligatures in %s without normalizing other characters", (encoding, codes, expected) => {
  const doc = PdfDocument.create(), page = doc.addPage([200, 100]);
  const font = cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica"), Encoding: cosName(encoding) });
  dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({ F1: font }) }));
  page.setRawContentStream(`BT /F1 20 Tf 10 30 Td <${codes}> Tj ET`);
  expect(page.evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join("")).toBe(expected);
});
