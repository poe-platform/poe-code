import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { cosArray, cosDict, cosName, cosNumber, cosStream, dictGet, dictSet } from "../ast.js";
import { decodePng, renderDisplayListToBitmap } from "../render/raster.js";
import { renderRetainedPagePixels } from "../render/retained-page-pixels.js";
import { STANDARD_FONT_CFF_BASE64 } from "./standard-font-data.js";

async function render(bytes: Uint8Array, retained: boolean) {
  if (!retained) return renderDisplayListToBitmap(PdfDocument.load(bytes).getPage(0).evaluateDisplayList(), { dpi: 72 });
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input.pdf", bytes);
  const storage = { fs, directory: "/scratch" };
  const source = await PdfFileSource.open(fs, "/input.pdf");
  const document = await PdfRetainedDocument.open(source, storage);
  const imageStorage = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 2);
  try {
    const page = (await document.pages().next()).value!;
    const image = await renderRetainedPagePixels(page, storage, { dpi: 72, imageStorage });
    const chunks = [];
    for await (const chunk of image.pixels) chunks.push(chunk.slice());
    return { width: image.width, height: image.height, data: new Uint8Array(Buffer.concat(chunks)) };
  } finally {
    await imageStorage.close();
    await document.close();
    await source.close();
    await fs.destroy();
  }
}

it.each([false, true])("renders MuPDF name-keyed CFF in an Identity-H Type0 font (retained=%s)", async retained => {
  const bytes = readFileSync(new URL("../fixtures/mupdf-name-keyed-cff.pdf", import.meta.url));
  const expected = decodePng(readFileSync(new URL("../fixtures/mupdf-name-keyed-cff.png", import.meta.url)));
  const actual = await render(bytes, retained);
  expect(PdfDocument.load(bytes).extractText()).toContain("CABIN 2048");
  expect([actual.width, actual.height]).toEqual([expected.width, expected.height]);
  // Compare coverage against native MuPDF, allowing edge antialiasing differences.
  // Normalize by ink, not the large white page, so missing/wrong glyphs cannot pass.
  let difference = 0, ink = 0;
  for (let i = 0; i < actual.data.length; i += 4) {
    difference += Math.abs(actual.data[i]! - expected.data[i]!);
    ink += 255 - expected.data[i]!;
  }
  expect(difference / ink).toBeLessThan(0.3);
  // Extraction labels must not select outlines, including composite CFF fonts.
  const relabeled = PdfDocument.load(bytes);
  let changed = 0;
  for (const { value } of relabeled.cos.objects.values()) {
    if (value.kind !== "dict") continue;
    const subtype = dictGet(value, "Subtype");
    if (subtype?.kind !== "name" || subtype.decoded !== "Type0") continue;
    dictSet(value, "ToUnicode", relabeled.cos.allocateObject(cosStream(new TextEncoder().encode(
      "1 begincodespacerange <0000> <FFFF> endcodespacerange 1 beginbfrange <0000> <FFFF> <005A> endbfrange"
    ))));
    changed++;
  }
  expect(changed).toBe(1);
  expect(relabeled.extractText()).not.toContain("CABIN");
  expect(await render(relabeled.save(), retained)).toEqual(actual);
});

it.each([false, true])("preserves simple Type1C Encoding and Differences independently of ToUnicode (retained=%s)", async retained => {
  const doc = PdfDocument.create(), page = doc.addPage([100, 60]);
  const program = doc.cos.allocateObject(cosStream(Uint8Array.from(atob(STANDARD_FONT_CFF_BASE64["Times-Italic"]), char => char.charCodeAt(0)), { dict: cosDict({ Subtype: cosName("Type1C") }) }));
  const font = cosDict({
    Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("EmbeddedItalic"),
    FirstChar: cosNumber(65), LastChar: cosNumber(66), Widths: cosArray([cosNumber(611), cosNumber(611)]),
    Encoding: cosName("WinAnsiEncoding"),
    FontDescriptor: cosDict({ Type: cosName("FontDescriptor"), FontFile3: program })
  });
  dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({ F1: doc.cos.allocateObject(font) }) }));
  page.setRawContentStream("BT /F1 30 Tf 10 20 Td (AB) Tj ET");
  const expected = await render(doc.save(), false);
  dictSet(font, "Encoding", cosDict({ BaseEncoding: cosName("WinAnsiEncoding"), Differences: cosArray([cosNumber(65), cosName("B"), cosName("A")]) }));
  dictSet(font, "ToUnicode", doc.cos.allocateObject(cosStream(new TextEncoder().encode("1 begincodespacerange <00> <FF> endcodespacerange 2 beginbfchar <41> <005A> <42> <005A> endbfchar"))));
  page.setRawContentStream("BT /F1 30 Tf 10 20 Td (BA) Tj ET");
  const bytes = doc.save();
  expect(PdfDocument.load(bytes).extractText()).toContain("ZZ");
  expect(await render(bytes, retained)).toEqual(expected);
});
