import { cosArray, cosDict, cosName, cosNumber, cosStream, dictSet } from "../ast.js";
import { UnicodeCMap } from "./unicode-cmap.js";
import { UNICNS_H, UNICNS_V } from "./unicns-data.js";
import { UNIKS_H, UNIKS_V } from "./uniks-data.js";
import { readCMapCharacters } from "./cmap.js";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { renderRetainedPagePixels } from "../render/retained-page-pixels.js";
import { PdfFileSource } from "../source.js";

// PyMuPDF fixtures and independent reference extracts from the reported reproduction.
const invoices = [
  { language: "korean-utf16-minimal", expected: ["한국어", "테스트", "KR-907", "25000", "KRW", "CONTROL-ASCII-901"] },
  { language: "korean-ucs2-control", expected: ["한국어", "테스트", "KR-907", "25000", "KRW", "CONTROL-ASCII-901"] },
  { language: "traditional-chinese-utf16", expected: ["繁體中文", "台灣", "TW-208", "100元", "CONTROL-ASCII-902"] },
  { language: "traditional-chinese-gb-control", expected: ["繁體中文", "台灣", "TW-208", "100元", "CONTROL-ASCII-902"] },
];

it.each(invoices)("extracts the $language CJK fixture through the buffered API and renders its first line", ({ language, expected }) => {
  const input = readFileSync(new URL(`../fixtures/cjk-utf16/${language}.pdf`, import.meta.url));
  const doc = PdfDocument.load(input);
  const glyphs = doc.getPage(0).evaluateDisplayList().glyphs;
  for (const character of expected.join("")) {
    if (character === " ") continue;
    expect(glyphs.find(g => g.unicode === character)?.outline?.segments.length, character).toBeGreaterThan(0);
  }
  const bitmap = doc.getPage(0).renderToBitmap({ dpi: 72 });
  // The missing line is above the independent Helvetica footer.
  expect(bitmap.data.slice(0, bitmap.width * 100 * 4).filter((v, i) => i % 4 !== 3 && v < 128).length).toBeGreaterThan(1000);
  for (const mode of ["raw", "layout", undefined] as const) {
    const text = doc.extractText(mode);
    for (const value of expected) expect(text).toContain(value);
  }
});

it.each(invoices)("extracts the $language CJK fixture through the retained API and matches buffered pixels", async ({ language, expected }) => {
  const input = readFileSync(new URL(`../fixtures/cjk-utf16/${language}.pdf`, import.meta.url));
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input", input);
  const storage = { fs, directory: "/scratch" };
  const source = await PdfFileSource.open(fs, "/input");
  const doc = await PdfRetainedDocument.open(source, storage);
  const pathStorage = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 2);
  try {
    let text = "";
    const decoder = new TextDecoder();
    for await (const page of doc.pages()) {
      for await (const bytes of page.streamLayoutText(storage)) text += decoder.decode(bytes, { stream: true });
      const glyphs = [];
      for await (const event of page.evaluateSteps(storage, { pathStorage })) {
        if (event.operation.kind === "glyph") glyphs.push(event.operation.value);
      }
      for (const character of expected.join("")) {
        if (character === " ") continue;
        expect(glyphs.find(g => g.unicode === character)?.outline?.segments.length, character).toBeGreaterThan(0);
      }
      const image = await renderRetainedPagePixels(page, storage, { dpi: 72, imageStorage: pathStorage });
      const chunks = [];
      for await (const chunk of image.pixels) chunks.push(chunk.slice());
      const bitmap = PdfDocument.load(input).getPage(0).renderToBitmap({ dpi: 72 });
      expect(new Uint8Array(Buffer.concat(chunks))).toEqual(bitmap.data);
      const buffered = PdfDocument.load(input).getPage(0).evaluateDisplayList().glyphs;
      expect(glyphs.map(g => [g.unicode, g.matrix, g.advanceWidth]))
        .toEqual(buffered.map(g => [g.unicode, g.matrix, g.advanceWidth]));
    }
    text += decoder.decode();
    for (const value of expected) expect(text).toContain(value);
  } finally {
    await pathStorage.close();
    await doc.close();
    await source.close();
    await fs.destroy();
  }
});

it.each([
  ["UniKS", "HYSMyeongJo-Medium", "0041ac003001", "A가、", [34, 1086, 102], 8056],
  ["UniCNS", "Fangti", "00414e2dff08", "A中（", [34, 661, 128], 130],
] as const)("uses %s UTF16 CIDs for glyph advances and vertical overrides", (family, name, hex, text, horizontalCids, verticalCid) => {
  for (const vertical of [false, true]) {
    const cids = [...horizontalCids.slice(0, 2), vertical ? verticalCid : horizontalCids[2]];
    const doc = PdfDocument.create(), page = doc.addPage([200, 200]);
    const descendant = cosDict({
      Subtype: cosName("CIDFontType0"), BaseFont: cosName(name),
      W: cosArray(cids.flatMap((cid, i) => [cosNumber(cid), cosArray([cosNumber(400 + i * 100)])])),
      W2: cosArray(cids.flatMap((cid, i) => [cosNumber(cid), cosArray([-700 - i * 100, 200, 800].map(value => cosNumber(value)))])),
    });
    const font = cosDict({ Type: cosName("Font"), Subtype: cosName("Type0"), BaseFont: cosName(name),
      Encoding: cosName(`${family}-UTF16-${vertical ? "V" : "H"}`), DescendantFonts: cosArray([descendant]) });
    dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({ F: font }) }));
    page.setRawContentStream(`BT /F 10 Tf 20 180 Td <${hex}> Tj ET`);
    const glyphs = page.evaluateDisplayList().glyphs;
    expect(glyphs.map(g => g.unicode).join("")).toBe(text);
    expect(glyphs.map(g => g.advanceWidth)).toEqual(vertical ? [7, 8, 9] : [4, 5, 6]);
    // An explicit CMap is an independent control for CID widths and glyphs.
    dictSet(font, "Encoding", cosStream(new TextEncoder().encode(
      `/WMode ${vertical ? 1 : 0} def 1 begincodespacerange <0000> <ffff> endcodespacerange 3 begincidchar ` +
      cids.map((cid, i) => `<${hex.slice(i * 4, i * 4 + 4)}> ${cid}`).join(" ") + " endcidchar"
    )));
    dictSet(font, "ToUnicode", cosStream(new TextEncoder().encode(
      "1 begincodespacerange <0000> <ffff> endcodespacerange 3 beginbfchar " +
      cids.map((_, i) => { const code = hex.slice(i * 4, i * 4 + 4); return `<${code}> <${code}>`; }).join(" ") + " endbfchar"
    )));
    expect(page.evaluateDisplayList().glyphs).toEqual(glyphs);
  }
});

it.each([[UNICNS_H, UNICNS_V], [UNIKS_H, UNIKS_V]])("preserves UTF16 surrogate boundaries with bounded map allocation", (horizontal, vertical) => {
  let allocated = 0;
  const cmap = new UnicodeCMap(horizontal, vertical, false, bytes => { allocated += bytes; });
  expect(readCMapCharacters(cmap, Uint8Array.of(0xd8, 0x40, 0xdc, 0x21, 0x00, 0x41, 0x00)))
    .toEqual([{ charCode: 0xd840dc21, isSpace: false }, { charCode: 0x41, isSpace: false }]);
  expect(allocated).toBeLessThan(4096);
});

it("maps supplementary CNS characters to Adobe CNS1 CIDs", () => {
  const cmap = new UnicodeCMap(UNICNS_H, UNICNS_V, false, () => {});
  expect(cmap.lookup(0xd840dc21)).toBe(15861);
});
