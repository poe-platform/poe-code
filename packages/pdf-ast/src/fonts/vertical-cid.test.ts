import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { expect, it } from "vitest";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, dictSet } from "../index.js";

it.each(["Identity-V", "Identity-H", "embedded-V"])("places %s with CID vertical defaults and W2 overrides", async encoding => {
  const doc = PdfDocument.create(), page = doc.addPage([300, 300]);
  const vertical = encoding.endsWith("-V");
  const fonts = cosDict({});
  for (const [index, width] of [500, 1500].entries()) {
    dictSet(fonts, `F${index}`, cosDict({ Subtype: cosName("Type0"),
      ToUnicode: doc.cos.allocateObject(cosStream(new TextEncoder().encode("1 begincodespacerange <0000> <ffff> endcodespacerange 1 beginbfrange <0041> <0044> <0041> endbfrange"))),
      Encoding: encoding === "embedded-V" ? doc.cos.allocateObject(cosStream(new TextEncoder().encode("/WMode 1 def 1 begincodespacerange <0000> <ffff> endcodespacerange 1 begincidrange <0041> <0044> 65 endcidrange"))) : cosName(encoding),
      DescendantFonts: cosArray([cosDict({ Subtype: cosName("CIDFontType0"), DW: cosNumber(width),
        DW2: cosArray([cosNumber(850), cosNumber(-1100)]),
        W2: cosArray([cosNumber(65), cosArray([cosNumber(-900), cosNumber(200), cosNumber(700)]),
          cosNumber(66), cosNumber(67), cosNumber(-1200), cosNumber(300), cosNumber(800)]) })]) }));
  }
  dictSet(page.pageDict, "Resources", cosDict({ Font: fonts }));
  page.setRawContentStream("BT /F0 10 Tf 50 Tz 1 Tc 1 0 0 1 50 250 Tm [<0041> 200 <0042004300440044>] TJ /F1 10 Tf 1 0 0 1 150 250 Tm <00440044> Tj ET");
  const glyphs = PdfDocument.load(doc.save()).getPage(0).evaluateDisplayList().glyphs;
  expect(glyphs.map(g => g.unicode).join("")).toBe("ABCDDDD");
  const positions = glyphs.map(g => g.matrix.slice(4));
  expect(positions).toEqual(vertical
    ? [[50, 250], [50, 240], [50, 229], [50, 218], [50, 208], [150, 250], [150, 240]]
    : [[50, 250], [52, 250], [55, 250], [58, 250], [61, 250], [150, 250], [158, 250]]);
  if (vertical) {
    expect(glyphs.map(g => g.advanceWidth)).toEqual([9, 12, 12, 11, 11, 11, 11]);
    expect(glyphs[0]!.bbox[0]).toBe(49); // W2 origin x, including horizontal scale.
    expect(glyphs[3]!.bbox[0]).toBe(48.75); // Default origin x is half DW.
    expect(glyphs[5]!.bbox[0]).toBe(146.25);
    expect(glyphs[0]!.bbox[3]).toBeCloseTo(250.18);
    expect(glyphs[3]!.bbox[3]).toBeCloseTo(216.68);
  }
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", doc.save());
  const index = { fs: fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
  const retained = await PdfRetainedDocument.open(source, index);
  const storage = new PagedStorage({fs:fs, cwd: "/scratch", env: {}, signal: new AbortController().signal}, 2);
  try {
    const retainedPage = (await retained.pages().next()).value!, actual = [];
    for await (const event of retainedPage.evaluateSteps(index, {pathStorage: storage})) {
      if (event.operation.kind === "glyph") actual.push(event.operation.value);
    }
    expect(actual.map(({unicode, matrix, bbox, advanceWidth, vertical}) => ({unicode, matrix, bbox, advanceWidth, vertical})))
      .toEqual(glyphs.map(({unicode, matrix, bbox, advanceWidth, vertical}) => ({unicode, matrix, bbox, advanceWidth, vertical})));
  } finally {
    await storage.close(); await retained.close(); await source.close();
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  }
});

it.each(["logical", "layout", "raw"] as const)("retains four vertical Japanese strings in %s extraction", mode => {
  const input = readFileSync(new URL("../fixtures/vertical-cid.pdf", import.meta.url));
  const page = PdfDocument.load(input).getPage(0).extractPage({ mode });
  const lines = page.blocks.flatMap(b => b.lines);
  expect(lines.filter(l => l.text === "あ〜ー―あ")).toHaveLength(4);
  expect(lines).toHaveLength(mode === "raw" ? 5 : 8);
  for (const caption of ["DW 1500", "DW 500", "stroke", "fill stroke"]) expect(lines.map(l => l.text).join("\n")).toContain(caption);
  for (const line of lines.filter(l => l.text === "あ〜ー―あ")) expect(line.bbox[2] - line.bbox[0]).toBeLessThanOrEqual(90);
});
