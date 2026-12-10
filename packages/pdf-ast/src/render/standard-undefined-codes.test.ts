import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { cosArray, cosDict, cosName, cosNumber, cosStream, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { renderDisplayListToBitmap } from "./raster.js";
import { renderRetainedPagePixels } from "./retained-page-pixels.js";

for (const [fontName, undefinedCodes, defined] of [
  ["Symbol", "808385f0ff", "Α"],
  ["ZapfDingbats", "8e9195f0ff", "✡"],
] as const) {
  for (const override of ["none", "Differences", "ToUnicode", "WinAnsiEncoding"]) {
    it(`${fontName} leaves undefined codes blank with ${override}, including stored fonts`, async () => {
      const doc = PdfDocument.create(), page = doc.addPage([180, 60]);
      const font = cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName(fontName) });
      if (override === "Differences") {
        dictSet(font, "Encoding", cosDict({ Differences: cosArray([cosNumber(240), cosName("Alpha")]) }));
      } else if (override === "ToUnicode") {
        dictSet(font, "ToUnicode", doc.cos.allocateObject(cosStream(new TextEncoder().encode(
          "1 begincodespacerange <00> <ff> endcodespacerange 1 beginbfchar <f0> <0392> endbfchar"
        ))));
      } else if (override === "WinAnsiEncoding") dictSet(font, "Encoding", cosName(override));
      // Explicit widths make any loss of the undefined characters' advance observable.
      dictSet(font, "FirstChar", cosNumber(0));
      dictSet(font, "Widths", cosArray(Array.from({ length: 256 }, () => cosNumber(500))));
      dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({ F: font }) }));
      page.setRawContentStream(`BT /F 20 Tf 10 30 Td <41${undefinedCodes}41> Tj ET`);
      const expected = override === "WinAnsiEncoding"
        ? fontName === "Symbol" ? "A€ƒ…ðÿA" : "AŽ‘•ðÿA"
        : `${defined}${override === "Differences" ? "Α" : override === "ToUnicode" ? "Β" : ""}${defined}`;
      const display = page.evaluateDisplayList();
      expect(display.glyphs.map(glyph => glyph.unicode).join("")).toBe(expected);
      expect(display.glyphs.at(-1)!.matrix[4]).toBe(70);
      if (override !== "WinAnsiEncoding") {
        expect(page.extractText().replaceAll(" ", "").replaceAll("\n", "").trim()).toBe(expected);
        for (const index of [1, 2, 3, 5]) expect(display.glyphs[index]!.outline?.segments ?? []).toEqual([]);
      }
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", doc.save());
      const storage = { fs: fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
      const backing = new PagedStorage({ fs: fs, cwd: "/scratch", env: {}, signal: new AbortController().signal });
      const retained = await PdfRetainedDocument.open(source, storage);
      try {
        const retainedPage = (await retained.pages().next()).value!;
        const glyphs = [];
        for await (const event of retainedPage.evaluateSteps(storage, { imageStorage: backing })) {
          if (event.operation.kind === "glyph") glyphs.push(event.operation.value);
        }
        expect(glyphs.map(glyph => glyph.unicode).join("")).toBe(expected);
        expect(glyphs.at(-1)!.matrix[4]).toBe(70);
        if (override === "none") {
          let text = "";
          for await (const part of retainedPage.streamLayoutText(storage, { imageStorage: backing })) text += new TextDecoder().decode(part);
          expect(text.replaceAll(" ", "").replaceAll("\n", "").trim()).toBe(expected);
          // Render only the two defined glyphs at the same positions as an independent pixel reference.
          page.setRawContentStream("BT /F 20 Tf 10 30 Td <41> Tj 60 0 Td <41> Tj ET");
          const reference = renderDisplayListToBitmap(page.evaluateDisplayList(), { scale: 1 });
          expect(reference.data.some(value => value !== 255)).toBe(true);
          expect(renderDisplayListToBitmap(display, { scale: 1 }).data).toEqual(reference.data);
          const image = await renderRetainedPagePixels(retainedPage, storage, { scale: 1, imageStorage: backing });
          const chunks = [];
          for await (const chunk of image.pixels) chunks.push(chunk.slice());
          expect(new Uint8Array(Buffer.concat(chunks))).toEqual(reference.data);
        }
      } finally {
        await retained.close(); await backing.close(); await source.close();
      }
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    });
  }
}

it("keeps defined ZapfDingbats brackets in the 0x80–0x8d range", () => {
  const doc = PdfDocument.create(), page = doc.addPage();
  dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({ F: cosDict({
    Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("ZapfDingbats"),
  }) }) }));
  page.setRawContentStream("BT /F 20 Tf 10 30 Td <808182838485868788898a8b8c8d> Tj ET");
  const glyphs = page.evaluateDisplayList().glyphs;
  expect(glyphs.map(glyph => glyph.unicode).join("")).toBe("❨❩❪❫❬❭❮❯❰❱❲❳❴❵");
  expect(glyphs.every(glyph => glyph.outline?.segments.length)).toBe(true);
});
