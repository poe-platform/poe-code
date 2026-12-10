import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { UnicodeCMap } from "./unicode-cmap.js";
import { UNIGB_H, UNIGB_V } from "./unigb-data.js";
import { UNIJIS_H, UNIJIS_V } from "./unijis-data.js";
import { PdfDocument, cosArray, cosNumber, cosName, cosRef, cosStream, dictSet } from "../index.js";

const input = readFileSync(new URL("../fixtures/unigb-vertical.pdf", import.meta.url));

it.each(["UniGB", "UniJIS"].flatMap(family => [false, true].map(horizontal => [family, horizontal] as const)))("maps %s codes to Unicode and CID metrics, horizontal=%s", (family, horizontal) => {
  const doc = PdfDocument.load(input), font = doc.cos.resolve(cosRef(4));
  if (font?.kind !== "dict") throw new Error("Expected font");
  dictSet(font, "Encoding", cosName(`${family}-UTF16-${horizontal ? "H" : "V"}`));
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
  dictSet(font, "Encoding", cosName(`${family}-UTF16-${horizontal ? "H" : "V"}`));
  dictSet(font, "ToUnicode", doc.cos.allocateObject(cosStream(new TextEncoder().encode(
    "1 begincodespacerange <0000> <ffff> endcodespacerange 1 beginbfchar <0048> <005a> endbfchar"
  ))));
  const relabeled = doc.getPage(0).evaluateDisplayList().glyphs;
  expect(relabeled[0]!.unicode).toBe("Z");
  expect(relabeled.map(g => g.advanceWidth)).toEqual(glyphs.map(g => g.advanceWidth));
});

it.each(["UniGB", "UniJIS"].flatMap(family => [false, true].map(vertical => [family, vertical] as const)))("decodes %s variants and supplementary Unicode, vertical=%s", async (family, vertical) => {
  const japanese = family === "UniJIS";
  const first = japanese ? "3042" : "4e2d", supplementary = japanese ? "d840dc0b" : "d840dc87";
  const cids = japanese ? [843, vertical ? 7887 : 634, 13839] : [4559, vertical ? 575 : 97, 22048];
  const doc = PdfDocument.load(input), font = doc.cos.resolve(cosRef(4));
  if (font?.kind !== "dict") throw new Error("Expected font");
  dictSet(font, "Encoding", cosName(`${family}-UTF16-${vertical ? "V" : "H"}`));
  const descendant = doc.cos.resolve(cosRef(5));
  if (descendant?.kind !== "dict") throw new Error("Expected descendant");
  dictSet(descendant, "W", cosArray(cids.flatMap((cid, i) => [cosNumber(cid!), cosArray([cosNumber(400 + i * 100)])])));
  dictSet(descendant, "W2", cosArray(cids.flatMap((cid, i) => [cosNumber(cid!), cosArray([-600 - i * 100, 200 + i * 100, 800].map(value => cosNumber(value)))])));
  doc.getPage(0).setRawContentStream(`BT /F1 12 Tf 10 190 Td <${first}3001${supplementary}> Tj ET`);
  const glyphs = doc.getPage(0).evaluateDisplayList().glyphs;
  expect(glyphs.map(g => g.unicode)).toEqual(japanese ? ["あ", "、", "𠀋"] : ["中", "、", "𠂇"]);
  glyphs.forEach((glyph, i) => expect(glyph.advanceWidth).toBeCloseTo(((vertical ? 600 : 400) + i * 100) * 12 / 1000));
  dictSet(font, "ToUnicode", doc.cos.allocateObject(cosStream(new TextEncoder().encode(
    `1 begincodespacerange <0000> <ffff> endcodespacerange 3 beginbfchar <${first}> <${first}> <3001> <3001> <${supplementary}> <${supplementary}> endbfchar`
  ))));
  // Encoding, rather than ToUnicode's shorter codespace, frames retained text.
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", doc.save());
  const source = await PdfFileSource.open(fs, "/input"), index = { fs: fs, directory: "/scratch" };
  const retained = await PdfRetainedDocument.open(source, index);
  const storage = new PagedStorage({ fs: fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 2);
  try {
    const page = (await retained.pages().next()).value!, actual = [];
    for await (const event of page.evaluateSteps(index, { pathStorage: storage })) {
      if (event.operation.kind === "glyph") actual.push(event.operation.value);
    }
    expect(actual.map(g => [g.unicode, g.matrix, g.advanceWidth]))
      .toEqual(glyphs.map(g => [g.unicode, g.matrix, g.advanceWidth]));
  } finally { await storage.close(); await retained.close(); await source.close(); }
  dictSet(font, "Encoding", doc.cos.allocateObject(cosStream(new TextEncoder().encode(
    `/WMode ${vertical ? 1 : 0} def 3 begincodespacerange <0000> <d7ff> <d800dc00> <dbffdfff> <e000> <ffff> endcodespacerange 3 begincidchar <${first}> ${cids[0]} <3001> ${cids[1]} <${supplementary}> ${cids[2]} endcidchar`
  ))));
  expect(doc.getPage(0).evaluateDisplayList().glyphs).toEqual(glyphs);
});

it("looks up the complete horizontal map and vertical overrides without expanding font state", () => {
  for (const vertical of [false, true]) {
    let allocated = 0;
    const cmap = new UnicodeCMap(UNIGB_H, UNIGB_V, vertical, bytes => { allocated += bytes; });
    expect(allocated).toBe(1072);
    expect([0x20, 0x48, 0x4e2d, 0x3001, 0xd840dc87].map(code => cmap.lookup(code)))
      .toEqual([1, 41, 4559, vertical ? 575 : 97, 22048]);
    expect(cmap.lookup(0xffff)).toBeUndefined();
    const jis = new UnicodeCMap(UNIJIS_H, UNIJIS_V, vertical, () => {});
    expect([0x20, 0x48, 0x3042, 0x3001, 0xd840dc0b].map(code => jis.lookup(code)))
      .toEqual([1, 41, 843, vertical ? 7887 : 634, 13839]);
    expect(jis.lookup(0xffff)).toBeUndefined();
  }
  const failure = new Error("font budget");
  expect(() => new UnicodeCMap(UNIGB_H, UNIGB_V, false, () => { throw failure; })).toThrow(failure);
});
