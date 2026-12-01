import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFileSystem } from "@poe-code/safe-fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { UniGBCMap } from "./unigb.js";
import { PdfDocument, cosName, cosRef, cosStream, dictSet } from "../index.js";

const input = readFileSync(new URL("../fixtures/unigb-vertical.pdf", import.meta.url));

it.each([false, true])("maps UniGB codes to Unicode and CID metrics, horizontal=%s", horizontal => {
  const doc = PdfDocument.load(input), font = doc.cos.resolve(cosRef(4));
  if (font?.kind !== "dict") throw new Error("Expected font");
  if (horizontal) dictSet(font, "Encoding", cosName("UniGB-UTF16-H"));
  const glyphs = doc.getPage(0).evaluateDisplayList().glyphs;
  expect(glyphs.map(g => g.unicode).join("")).toBe("Hello World!");
  const widths = horizontal
    ? [722, 556, 222, 222, 556, 278, 944, 556, 333, 222, 556, 278]
    : [918, 723, 918, 918, 723, 723, 918, 723, 723, 918, 918, 918];
  glyphs.forEach((glyph, i) => expect(glyph.advanceWidth).toBeCloseTo(widths[i]! * 12 / 1000));
  // Explicit encoding is an independent control for both glyphs and geometry.
  dictSet(font, "ToUnicode", doc.cos.allocateObject(cosStream(new TextEncoder().encode(
    "1 begincodespacerange <0000> <ffff> endcodespacerange 1 beginbfrange <0020> <007e> <0020> endbfrange"
  ))));
  expect(doc.getPage(0).evaluateDisplayList().glyphs).toEqual(glyphs);
  dictSet(font, "Encoding", doc.cos.allocateObject(cosStream(new TextEncoder().encode(
    `/WMode ${horizontal ? 0 : 1} def 1 begincodespacerange <0000> <ffff> endcodespacerange 1 begincidrange <0020> <007e> 1 endcidrange`
  ))));
  expect(doc.getPage(0).evaluateDisplayList().glyphs).toEqual(glyphs);
});

it.each([false, true])("decodes Chinese, vertical variants and supplementary Unicode, vertical=%s", async vertical => {
  const doc = PdfDocument.load(input), font = doc.cos.resolve(cosRef(4));
  if (font?.kind !== "dict") throw new Error("Expected font");
  dictSet(font, "Encoding", cosName(vertical ? "UniGB-UTF16-V" : "UniGB-UTF16-H"));
  doc.getPage(0).setRawContentStream("BT /F1 12 Tf 10 190 Td <4e2d3001d840dc87> Tj ET");
  const glyphs = doc.getPage(0).evaluateDisplayList().glyphs;
  expect(glyphs.map(g => g.unicode)).toEqual(["中", "、", "𠂇"]);
  dictSet(font, "ToUnicode", doc.cos.allocateObject(cosStream(new TextEncoder().encode(
    "1 begincodespacerange <0000> <ffff> endcodespacerange 3 beginbfchar <4e2d> <4e2d> <3001> <3001> <d840dc87> <d840dc87> endbfchar"
  ))));
  // Encoding, rather than ToUnicode's shorter codespace, frames retained text.
  const fs = createMemoryFileSystem(); await fs.mkdir("/scratch"); await fs.writeFile("/input", doc.save());
  const source = await PdfFileSource.open(fs, "/input"), index = { fs, directory: "/scratch" };
  const retained = await PdfRetainedDocument.open(source, index);
  const storage = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 2);
  try {
    const page = (await retained.pages().next()).value!, actual = [];
    for await (const event of page.evaluateSteps(index, { pathStorage: storage })) {
      if (event.operation.kind === "glyph") actual.push(event.operation.value);
    }
    expect(actual.map(g => [g.unicode, g.matrix, g.advanceWidth]))
      .toEqual(glyphs.map(g => [g.unicode, g.matrix, g.advanceWidth]));
  } finally { await storage.close(); await retained.close(); await source.close(); }
  dictSet(font, "Encoding", doc.cos.allocateObject(cosStream(new TextEncoder().encode(
    `/WMode ${vertical ? 1 : 0} def 3 begincodespacerange <0000> <d7ff> <d800dc00> <dbffdfff> <e000> <ffff> endcodespacerange 3 begincidchar <4e2d> 4559 <3001> ${vertical ? 575 : 97} <d840dc87> 22048 endcidchar`
  ))));
  expect(doc.getPage(0).evaluateDisplayList().glyphs).toEqual(glyphs);
});

it("looks up the complete horizontal map and vertical overrides without expanding font state", () => {
  for (const vertical of [false, true]) {
    let allocated = 0;
    const cmap = new UniGBCMap(vertical, bytes => { allocated += bytes; });
    expect(allocated).toBe(1072);
    expect([0x20, 0x48, 0x4e2d, 0x3001, 0xd840dc87].map(code => cmap.lookup(code)))
      .toEqual([1, 41, 4559, vertical ? 575 : 97, 22048]);
    expect(cmap.lookup(0xffff)).toBeUndefined();
  }
  const failure = new Error("font budget");
  expect(() => new UniGBCMap(false, () => { throw failure; })).toThrow(failure);
});
