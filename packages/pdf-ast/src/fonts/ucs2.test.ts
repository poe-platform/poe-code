import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { cosArray, cosDict, cosName, cosNumber, cosStream, dictSet } from "../ast.js";
import { UnicodeCMap } from "./unicode-cmap.js";
import { UNIJIS_UCS2_H, UNIJIS_UCS2_V } from "./unijis-ucs2-data.js";
import { readCMapCharacters } from "./cmap.js";
import { getStandardFontOutlines } from "./standard-outlines.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";

// ReportLab UnicodeCIDFont invoices, independently decoded with MuPDF 1.23.10.
const invoices = [
  { language: "japanese", expected: ["請求書", "テスト株式会社", "JP-7421", "1350 JPY"] },
  { language: "chinese", expected: ["发票", "示例公司", "CN-2816", "268 CNY"] },
  { language: "korean", expected: ["청구서", "예시 회사", "KR-6934", "25000 KRW"] },
];

it.each(invoices)("extracts the $language UCS2 invoice through the buffered API", ({ language, expected }) => {
  const input = readFileSync(new URL(`../fixtures/cjk-ucs2/invoice-${language}.pdf`, import.meta.url));
  const doc = PdfDocument.load(input);
  for (const mode of ["raw", "layout", undefined] as const) {
    const text = doc.extractText(mode);
    for (const value of expected) expect(text).toContain(value);
    expect(text).toContain("Synthetic test invoice. Not a real transaction.");
  }
});

it.each(invoices)("extracts the $language UCS2 invoice through the retained API", async ({ language, expected }) => {
  const input = readFileSync(new URL(`../fixtures/cjk-ucs2/invoice-${language}.pdf`, import.meta.url));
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
      const buffered = PdfDocument.load(input).getPage(0).evaluateDisplayList().glyphs;
      expect(glyphs.map(g => [g.unicode, g.matrix, g.advanceWidth]))
        .toEqual(buffered.map(g => [g.unicode, g.matrix, g.advanceWidth]));
    }
    text += decoder.decode();
    for (const value of expected) expect(text).toContain(value);
    expect(text).toContain("Synthetic test invoice. Not a real transaction.");
  } finally {
    await pathStorage.close();
    await doc.close();
    await source.close();
  }
});

it.each([
  ["UniJIS", "HeiseiMin-W3", "007c30423001", "|あ、", [93, 843, 634], 7887],
  ["UniGB", "STSong-Light", "30f84e2d3001", "ヸ中、", [22391, 4559, 97], 575],
  ["UniKS", "HYSMyeongJo-Medium", "0041ac003001", "A가、", [34, 1086, 102], 8056],
] as const)("uses %s UCS2 CIDs for glyph advances and vertical overrides", (family, name, hex, text, horizontalCids, verticalCid) => {
  for (const vertical of [false, true]) {
    const cids = [...horizontalCids.slice(0, 2), vertical ? verticalCid : horizontalCids[2]];
    const doc = PdfDocument.create(), page = doc.addPage([200, 200]);
    const descendant = cosDict({
      Subtype: cosName("CIDFontType0"), BaseFont: cosName(name),
      W: cosArray(cids.flatMap((cid, i) => [cosNumber(cid), cosArray([cosNumber(400 + i * 100)])])),
      W2: cosArray(cids.flatMap((cid, i) => [cosNumber(cid), cosArray([-700 - i * 100, 200, 800].map(value => cosNumber(value)))])),
    });
    const font = cosDict({ Type: cosName("Font"), Subtype: cosName("Type0"), BaseFont: cosName(name),
      Encoding: cosName(`${family}-UCS2-${vertical ? "V" : "H"}`), DescendantFonts: cosArray([descendant]) });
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

it("keeps UCS2 code units separate and ignores a truncated final code", () => {
  const cmap = new UnicodeCMap(UNIJIS_UCS2_H, UNIJIS_UCS2_V, false, () => {}, true);
  expect(readCMapCharacters(cmap, Uint8Array.of(0xd8, 0x40, 0xdc, 0x0b, 0x30, 0x42, 0x00)))
    .toEqual([{ charCode: 0xd840, isSpace: false }, { charCode: 0xdc0b, isSpace: false }, { charCode: 0x3042, isSpace: false }]);
  expect(cmap.lookup(0xd840dc0b)).toBeUndefined();
});

it.each(invoices)("renders outlines for every non-space $language invoice character", ({ language, expected }) => {
  const input = readFileSync(new URL(`../fixtures/cjk-ucs2/invoice-${language}.pdf`, import.meta.url));
  const glyphs = PdfDocument.load(input).getPage(0).evaluateDisplayList().glyphs;
  for (const value of expected) {
    for (const character of value) {
      if (character === " ") continue;
      const glyph = glyphs.find(g => g.unicode === character);
      expect(glyph?.outline?.segments.length, character).toBeGreaterThan(0);
    }
  }
});

it("loads distant Hangul syllables with bounded fallback allocations", () => {
  let allocated = 0;
  const font = getStandardFontOutlines("HYSMyeongJo-Medium", { onAllocation(bytes) { allocated += bytes; } });
  font.getGlyphOutline(0x2708);
  const before = allocated;
  for (const code of [0xac00, 0xb098, 0xd7a3]) expect(font.getGlyphOutline(code).length).toBeGreaterThan(0);
  expect(allocated - before).toBeLessThan(2 * 1024 * 1024);
});
