import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { PdfDocument, renderDisplayListToBitmap, renderDisplayListToSvg, parseTrueTypeFont, embedTrueTypeFontInCos, cosArray, cosName, cosNumber, cosStream, cosDict, dictGet, dictSet, type PdfCosNode } from "../index.js";

// Existing in-memory triangle font from document.test.ts.
function triangleFont(notdef = false, withCmap = true, options: Parameters<typeof parseTrueTypeFont>[1] = {}) {
  const buf = new ArrayBuffer(512);
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);
  dv.setUint32(0, 0x00010000);
  dv.setUint16(4, withCmap ? 7 : 6);
  const writeTag = (off: number, tag: string, tOff: number, tLen: number) => {
    for (let i = 0; i < 4; i++) u8[off + i] = tag.charCodeAt(i);
    dv.setUint32(off + 8, tOff);
    dv.setUint32(off + 12, tLen);
  };
  writeTag(12, "head", 140, 54);
  writeTag(28, "maxp", 196, 6);
  writeTag(44, "hhea", 204, 36);
  writeTag(60, "hmtx", 240, 8);
  writeTag(76, "loca", 248, 6);
  writeTag(92, "glyf", 256, 32);
  writeTag(108, "cmap", 300, 44);
  dv.setUint16(140 + 18, 1000);
  dv.setInt16(140 + 50, 0);
  dv.setUint16(196 + 4, 2);
  dv.setInt16(204 + 4, 800);
  dv.setInt16(204 + 6, -200);
  dv.setUint16(204 + 34, 2);
  dv.setUint16(240, 500);
  dv.setUint16(244, 700);
  dv.setUint16(248, 0);
  dv.setUint16(250, 0);
  dv.setUint16(252, 12);
  dv.setInt16(256, 1);
  dv.setInt16(258, 100);
  dv.setInt16(260, 0);
  dv.setInt16(262, 600);
  dv.setInt16(264, 700);
  dv.setUint16(266, 2);
  dv.setUint16(268, 0);
  u8[270] = 0x01 | 0x02 | 0x20;
  u8[271] = 0x01 | 0x02 | 0x04 | 0x10;
  u8[272] = 0x01 | 0x02 | 0x04;
  u8[273] = 100;
  u8[274] = 250;
  u8[275] = 250;
  u8[276] = 250;
  u8[277] = 250;
  dv.setUint16(300, 0);
  dv.setUint16(302, 1);
  dv.setUint16(304, 3);
  dv.setUint16(306, 1);
  dv.setUint32(308, 12);
  const f4 = 312;
  dv.setUint16(f4, 4);
  dv.setUint16(f4 + 2, 32);
  dv.setUint16(f4 + 6, 4);
  dv.setUint16(f4 + 14, 0x0041);
  dv.setUint16(f4 + 16, 0xffff);
  dv.setUint16(f4 + 18, 0);
  dv.setUint16(f4 + 20, 0x0041);
  dv.setUint16(f4 + 22, 0xffff);
  dv.setInt16(f4 + 24, -64);
  dv.setInt16(f4 + 26, 1);
  dv.setUint16(f4 + 28, 0);
  dv.setUint16(f4 + 30, 0);

  if (notdef) dv.setUint16(250, 12); // Put the triangle in glyph zero, leaving glyph one empty.
  return parseTrueTypeFont(u8, options);
}

function evaluate(cid: number, mapping: PdfCosNode | undefined, options: { unicode?: string; notdef?: boolean; encoding?: string; mappedCid?: number; byteLength?: number; withCmap?: boolean; onDocument?:(doc:PdfDocument)=>void } = {}) {
  const { unicode = "Z", notdef = false, encoding, mappedCid = cid, byteLength = 2, withCmap = true } = options;
  const doc = PdfDocument.create();
  const page = doc.addPage([200, 100]);
  const reference = embedTrueTypeFontInCos(doc.cos, triangleFont(notdef, withCmap), new Map([[cid, unicode]]));
  const font = doc.cos.resolveDict(reference)!;
  if (encoding) {
    dictSet(font, "Encoding", doc.cos.allocateObject(cosStream(new TextEncoder().encode(encoding))));
    const code = cid.toString(16).padStart(byteLength * 2, "0");
    const destination = Array.from({ length: unicode.length }, (_, i) => unicode.charCodeAt(i).toString(16).padStart(4, "0")).join("");
    dictSet(font, "ToUnicode", doc.cos.allocateObject(cosStream(new TextEncoder().encode(`1 begincodespacerange <${code}> <${code}> endcodespacerange 1 beginbfchar <${code}> <${destination}> endbfchar`))));
  }
  const descendant = doc.cos.resolveDict(doc.cos.resolveArray(dictGet(font, "DescendantFonts"))!.items[0])!;
  if (mapping) dictSet(descendant, "CIDToGIDMap", mapping.kind === "stream" ? doc.cos.allocateObject(mapping) : mapping);
  else descendant.entries.splice(descendant.entries.findIndex(entry => entry.key.decoded === "CIDToGIDMap"), 1);
  dictSet(descendant, "W", cosArray([cosNumber(mappedCid), cosArray([cosNumber(900)])]));
  dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({ F1: reference }) }));
  page.setRawContentStream(`BT /F1 100 Tf 10 10 Td <${cid.toString(16).padStart(byteLength * 2, "0")}> Tj ET`);
  options.onDocument?.(doc);
  return PdfDocument.load(doc.save()).getPage(0).evaluateDisplayList();
}

it("selects the mapped glyph independently of its ToUnicode text", () => {
  const display = evaluate(2, cosStream(Uint8Array.of(0, 0, 0, 0, 0, 1)));
  expect(display.glyphs[0]!.unicode).toBe("Z");
  expect(display.glyphs[0]!.advanceWidth).toBeCloseTo(90);
  expect(display.paths).toHaveLength(0);
  expect(display.glyphs[0]!.outline).toBeDefined();
  expect(display.glyphs[0]!.outline!.segments.filter(segment => segment.kind === "line")).toHaveLength(2);
});

it("keeps embedded glyph paint separate from page rules without changing pixels", () => {
  const display = evaluate(2, cosStream(Uint8Array.of(0, 0, 0, 0, 0, 1)));
  const glyph = display.glyphs[0]!;
  const { outline: glyphOutline, ...text } = glyph;
  const outline = glyphOutline!;
  const legacyGlyph = { ...text, renderMode: 3 as const };
  const legacy = {
    ...display,
    glyphs: [legacyGlyph],
    paths: [outline],
    operations: [{ kind: "path" as const, value: outline }, { kind: "glyph" as const, value: legacyGlyph }],
  };
  expect(renderDisplayListToBitmap(display, { dpi: 72 })).toEqual(renderDisplayListToBitmap(legacy, { dpi: 72 }));
  expect(display.paths).toEqual([]);
  expect(renderDisplayListToSvg(display)).toContain("<path ");
});

it.each([cosName("Identity"), cosStream(Uint8Array.of(0, 0, 0, 1))])("renders CID subsets without a cmap table: %s", mapping => {
  const display = evaluate(1, mapping, { withCmap: false });
  expect(display.glyphs[0]!.unicode).toBe("Z");
  expect(display.paths).toHaveLength(0);
  expect(display.glyphs[0]!.outline).toBeDefined();
  expect(display.glyphs[0]!.outline!.segments.filter(segment => segment.kind === "line")).toHaveLength(2);
});

it("retains glyph metrics and direct outlines when cmap is absent", () => {
  const font = triangleFont(false, false);
  expect(font.getAdvanceWidthUnits(1)).toBe(700);
  expect(font.getGlyphOutlineByGid(1).length).toBeGreaterThan(0);
});

it.each(["truncated header", "wrong glyph count", "reserved index", "truncated name", "out of bounds", "version 3"])("retains CID geometry with unusable optional post names: %s", damage => {
  const bytes = triangleFont().bytes, view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode("post"), 108);
  view.setUint32(116, damage === "out of bounds" ? 500 : 400);
  view.setUint32(120, damage === "truncated header" ? 16 : 40);
  view.setUint32(400, damage === "version 3" ? 0x00030000 : 0x00020000);
  view.setUint16(432, damage === "wrong glyph count" ? 3 : 2);
  view.setUint16(434, 0); view.setUint16(436, damage === "reserved index" ? 32768 : 258);
  bytes[438] = damage === "truncated name" ? 10 : 1; bytes[439] = 65;
  const font = parseTrueTypeFont(bytes);
  expect(font.glyphNames).toEqual([]);
  expect(font.getGlyphOutlineByGid(1).filter(segment => segment.kind === "line")).toHaveLength(2);
});

it.each([
  { version: 2, index: 36, name: "A", differences: false },
  { version: 2, index: 258, name: "triangle", differences: true },
  { version: 1, index: 1, name: ".null", differences: true },
])("uses post $version glyph names for a cmap-less simple font: $name", ({ version, index, name, differences }) => {
  const bytes = triangleFont().bytes, view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode("post"), 108); // Replace the cmap record.
  view.setUint32(116, 400); view.setUint32(120, 39 + name.length);
  view.setUint32(400, version * 65536);
  view.setUint16(432, 2); view.setUint16(434, 0); view.setUint16(436, index);
  bytes[438] = name.length; bytes.set(new TextEncoder().encode(name), 439);
  const doc = PdfDocument.create(), page = doc.addPage([200, 100]);
  const program = doc.cos.allocateObject(cosStream(bytes));
  const encoding = differences ? cosDict({ BaseEncoding: cosName("WinAnsiEncoding"), Differences: cosArray([cosNumber(65), cosName(name)]) }) : cosName("WinAnsiEncoding");
  const font = cosDict({ Type: cosName("Font"), Subtype: cosName("TrueType"), BaseFont: cosName("Triangle"), Encoding: encoding,
    FirstChar: cosNumber(65), Widths: cosArray([cosNumber(700)]), FontDescriptor: cosDict({ FontFile2: program }),
    ToUnicode: doc.cos.allocateObject(cosStream(new TextEncoder().encode("1 begincodespacerange <00> <ff> endcodespacerange 1 beginbfchar <41> <005a> endbfchar"))),
  });
  dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({ F1: doc.cos.allocateObject(font) }) }));
  page.setRawContentStream("BT /F1 100 Tf 10 10 Td (A) Tj ET");
  const display = PdfDocument.load(doc.save()).getPage(0).evaluateDisplayList();
  expect(display.glyphs[0]!.unicode).toBe("Z");
  expect(display.paths).toHaveLength(0);
  expect(display.glyphs[0]!.outline).toBeDefined();
  expect(display.glyphs[0]!.outline!.segments.filter(segment => segment.kind === "line")).toHaveLength(2);
});

it("honors an explicit glyph zero mapping even when ToUnicode matches another glyph", () => {
  const display = evaluate(1, cosStream(Uint8Array.of(0, 0, 0, 0)), { unicode: "A" });
  expect(display.glyphs[0]!.unicode).toBe("A");
  expect(display.paths).toHaveLength(0);
  expect(display.glyphs[0]!.outline?.segments).toEqual([]);
});

// PDF.js fonts.js maps a Windows Symbol cmap by character code and clears
// the high byte only in F000–F0FF, independently of ToUnicode labels.
it.each([0x41, 0xf041])("uses symbolic cmap character code %i independently of ToUnicode", code => {
  const bytes = triangleFont().bytes, view = new DataView(bytes.buffer);
  view.setUint16(306, 0); // Windows Symbol (3,0), instead of Unicode (3,1).
  view.setUint16(326, code); view.setUint16(332, code);
  view.setUint16(336, (1 - code) & 0xffff);
  const doc = PdfDocument.create(), page = doc.addPage([200, 100]);
  const font = cosDict({ Type: cosName("Font"), Subtype: cosName("TrueType"), BaseFont: cosName("Triangle"),
    FirstChar: cosNumber(65), Widths: cosArray([cosNumber(700)]),
    FontDescriptor: cosDict({ Flags: cosNumber(4), FontFile2: doc.cos.allocateObject(cosStream(bytes)) }),
    ToUnicode: doc.cos.allocateObject(cosStream(new TextEncoder().encode("1 begincodespacerange <00> <ff> endcodespacerange 1 beginbfchar <41> <005a> endbfchar"))),
  });
  dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({ F1: doc.cos.allocateObject(font) }) }));
  page.setRawContentStream("BT /F1 100 Tf 10 10 Td (A) Tj ET");
  const display = PdfDocument.load(doc.save()).getPage(0).evaluateDisplayList();
  expect(display.glyphs[0]!.unicode).toBe("Z");
  expect(display.paths).toHaveLength(0);
  expect(display.glyphs[0]!.outline).toBeDefined();
  expect(display.glyphs[0]!.outline!.segments.filter(segment => segment.kind === "line")).toHaveLength(2);
});

it("renders the first T in PDF.js issue2948 using its embedded symbol cmap", () => {
  const doc = PdfDocument.load(new Uint8Array(readFileSync(new URL("../fixtures/pdfjs-issue2948.pdf", import.meta.url))));
  const page = doc.getPage(0);
  page.setRawContentStream("BT /R10 100 Tf 10 10 Td <01> Tj ET");
  const display = page.evaluateDisplayList();
  expect(display.glyphs[0]!.unicode).toBe("T");
  // The actual capital T is a single contour; .notdef has two rectangular contours.
  expect(display.glyphs[0]!.outline!.segments.filter(segment => segment.kind === "move")).toHaveLength(1);
});

it("uses glyph zero when the CID is outside the mapping stream", () => {
  const display = evaluate(1, cosStream(Uint8Array.of(0, 0)), { unicode: "A" });
  expect(display.paths).toHaveLength(0);
  expect(display.glyphs[0]!.outline?.segments).toEqual([]);
});

it.each([undefined, cosName("Identity")])("retains identity CID mapping when CIDToGIDMap is %s", mapping => {
  expect(evaluate(1, mapping).glyphs[0]!.outline).toBeDefined();
});

it("paints the embedded .notdef outline for an explicit glyph zero mapping", () => {
  expect(evaluate(1, cosStream(Uint8Array.of(0, 0, 0, 0)), { notdef: true }).glyphs[0]!.outline).toBeDefined();
});

it("does not synthesize a fallback letter for an empty mapped glyph", () => {
  const display = evaluate(1, cosStream(Uint8Array.of(0, 0, 0, 0)), { unicode: "A" });
  const bitmap = renderDisplayListToBitmap(display, { dpi: 72 });
  expect(bitmap.data.every(value => value === 255)).toBe(true);
  expect(renderDisplayListToSvg(display)).not.toContain("<path ");
});

it.each([1, 2, 3, 4])("uses an embedded %i-byte Encoding CMap for CID and width selection", byteLength => {
  const source = 65;
  const code = source.toString(16).padStart(byteLength * 2, "0");
  const encoding = `begincmap /CMapType 1 def 1 begincodespacerange <${code}> <${code}> endcodespacerange 1 begincidchar <${code}> 2 endcidchar endcmap`;
  const display = evaluate(source, cosStream(Uint8Array.of(0, 0, 0, 0, 0, 1)), { encoding, mappedCid: 2, byteLength });
  expect(display.glyphs).toHaveLength(1);
  expect(display.glyphs[0]!.charCode).toBe(source);
  expect(display.glyphs[0]!.unicode).toBe("Z");
  expect(display.glyphs[0]!.advanceWidth).toBeCloseTo(90);
  expect(display.paths).toHaveLength(0);
  expect(display.glyphs[0]!.outline).toBeDefined();
});


it("admits TrueType metadata before allocating parser state", () => {
  const failure = new Error("font metadata owner rejected allocation");
  expect(() => triangleFont(false, true, { onAllocation() { throw failure; } })).toThrow(failure);
});

it("admits TrueType point and segment state before decoding an outline", () => {
  let rendering = false;
  const failure = new Error("font outline owner rejected allocation");
  const font = triangleFont(false, true, { onAllocation() { if (rendering) throw failure; } });
  rendering = true;
  expect(() => font.getGlyphOutlineByGid(1)).toThrow(failure);
});

it("rejects compact declarations of giant TrueType point arrays before decoding", () => {
  const bytes = triangleFont().bytes;
  new DataView(bytes.buffer).setUint16(266, 65535);
  const failure = new Error("point array exceeds containing budget");
  const font = parseTrueTypeFont(bytes, { onAllocation(size) { if (size > 100000) throw failure; } });
  expect(() => font.getGlyphOutlineByGid(1)).toThrow(failure);
});


it("renders a distant CID through caller-backed map ranges without materializing the map",async()=>{
 const {createMemoryFuseFileSystem}=await import("@poe-code/safe-fs"),{PagedStorage}=await import("@poe-code/safe-fs/storage");
 const {PdfFileSource}=await import("../source.js"),{PdfRetainedDocument}=await import("../retained-document.js"),{renderOperationStreamWindow}=await import("../render/raster.js");
 const mapping=new Uint8Array(131073);mapping[80001]=1;mapping[131072]=1;let input!:Uint8Array;
 const expected=evaluate(40000,cosStream(mapping),{onDocument(doc){input=doc.save();}}),bitmap=renderDisplayListToBitmap(expected,{scale:0.5});
 const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, "/scratch");await writeFuseFile(fs, "/input",input);
 const storage={fs:fs,directory:"/scratch"},source=await PdfFileSource.open(fs,"/input"),doc=await PdfRetainedDocument.open(source,storage),page=(await doc.pages().next()).value!,backing=new PagedStorage({fs:fs,cwd:"/scratch",env:{},signal:new AbortController().signal},2);
 try{
  // Font staging admits four fixed 64 KiB I/O buffers together; the 131073-byte
  // CID map must still never be admitted or materialized as one allocation.
  const operations=async function*(){for await(const event of page.evaluateSteps(storage,{imageStorage:backing,onAllocation(bytes){if(bytes!==defaultStorageCacheBytes&&bytes!==4*65536&&bytes>65536)throw Error("whole CID map allocation "+bytes);}}))if(!event.captured)yield event.operation;};
  expect(await renderOperationStreamWindow(expected,operations,{x:0,y:0,width:bitmap.width,height:bitmap.height},{scale:0.5})).toEqual(bitmap);
 }finally{await backing.close();await doc.close();await source.close();expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);}
});

// U+0020 maps to empty glyph 2; glyph 32 contains a triangle. Treating an
// empty outline as a missing mapping therefore paints a visible wrong glyph.
function emptyMappedGlyphPdf(text: string, blankLetter = false) {
  const original = triangleFont().bytes;
  const bytes = new Uint8Array(1024);
  bytes.set(original);
  const view = new DataView(bytes.buffer);
  view.setUint16(200, 33); // maxp.numGlyphs
  view.setUint16(238, 33); // hhea.numberOfHMetrics
  view.setUint32(68, 400); view.setUint32(72, 33 * 4); // hmtx
  view.setUint32(84, 544); view.setUint32(88, 34 * 2); // loca
  view.setUint32(100, 800); view.setUint32(104, 48); // glyf
  for (let i = 0; i < 33; i++) view.setUint16(400 + i * 4, 700);
  for (let i = 0; i < 34; i++) view.setUint16(544 + i * 2, i < 2 ? 0 : i < 33 ? 12 : 24);
  bytes.set(original.subarray(256, 280), 800);
  bytes.set(original.subarray(256, 280), 824);
  view.setUint32(120, 52); // cmap length
  const at = 312;
  view.setUint16(at + 2, 40); view.setUint16(at + 6, 6);
  [32, 65, 65535, 0, 32, 65, 65535, 65506, blankLetter ? 65473 : 65472, 1, 0, 0, 0]
    .forEach((value, i) => view.setUint16(at + 14 + i * 2, value));
  const doc = PdfDocument.create(), page = doc.addPage([100, 50]);
  const font = cosDict({
    Type: cosName("Font"), Subtype: cosName("TrueType"), BaseFont: cosName("Helvetica"),
    Encoding: cosName("WinAnsiEncoding"), FirstChar: cosNumber(32),
    Widths: cosArray(Array.from({ length: 34 }, () => cosNumber(700))),
    FontDescriptor: cosDict({ FontFile2: doc.cos.allocateObject(cosStream(bytes)) }),
  });
  dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({ F: doc.cos.allocateObject(font) }) }));
  page.setRawContentStream(`BT /F 20 Tf 5 10 Td (${text}) Tj ET`);
  return doc.save();
}

it.each([false, true])("keeps empty mapped TrueType glyphs blank (retained=%s)", async retained => {
  const { createMemoryFuseFileSystem } = await import("@poe-code/safe-fs");
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { PdfFileSource } = await import("../source.js");
  const { PdfRetainedDocument } = await import("../retained-document.js");
  const { renderOperationStreamWindow } = await import("../render/raster.js");
  for (const [text, blankLetter] of [[" ", false], ["A", true], ["A A", false]] as const) {
    const bytes = emptyMappedGlyphPdf(text, blankLetter);
    const display = PdfDocument.load(bytes).getPage(0).evaluateDisplayList();
    let bitmap;
    if (!retained) bitmap = renderDisplayListToBitmap(display, { scale: 1, transparent: true });
    else {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", bytes);
      const resources = { fs: fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
      const doc = await PdfRetainedDocument.open(source, resources);
      const backing = new PagedStorage({ fs: fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 2);
      try {
        const page = (await doc.pages().next()).value!;
        bitmap = await renderOperationStreamWindow(display, async function* () {
          for await (const event of page.evaluateSteps(resources, { imageStorage: backing }))
            if (!event.captured) yield event.operation;
        }, { x: 0, y: 0, width: 100, height: 50 }, { scale: 1, transparent: true });
      } finally { await backing.close(); await doc.close(); await source.close(); }
    }
    const painted = (left: number, right: number) => {
      let count = 0;
      for (let y = 0; y < bitmap.height; y++) for (let x = left; x < right; x++)
        if (bitmap.data[(y * bitmap.width + x) * 4 + 3]! > 0) count++;
      return count;
    };
    if (text === "A A") {
      expect(painted(0, 10)).toBeGreaterThan(10);
      expect(painted(10, 30)).toBe(0);
      expect(painted(30, 50)).toBeGreaterThan(10);
      expect(display.glyphs.map(glyph => glyph.matrix[4])).toEqual([5, 19, 33]);
    } else expect(painted(0, 100)).toBe(0);
    expect(display.glyphs.map(glyph => glyph.unicode).join("")).toBe(text);
  }
});

for (const format of [0, 6]) for (const encoding of ["subset", "MacRomanEncoding", "WinAnsiEncoding", "Differences"]) {
  it(`renders Macintosh format ${format} simple fonts (${encoding}) in memory and from storage`, async () => {
    const { createMemoryFuseFileSystem } = await import("@poe-code/safe-fs");
    const { PagedStorage } = await import("@poe-code/safe-fs/storage");
    const { PdfFileSource } = await import("../source.js");
    const { PdfRetainedDocument } = await import("../retained-document.js");
    const { renderOperationStreamWindow } = await import("../render/raster.js");
    const bytes = new Uint8Array(1024); bytes.set(triangleFont().bytes);
    const view = new DataView(bytes.buffer);
    view.setUint32(116, 600); view.setUint32(120, format === 0 ? 274 : 280);
    view.setUint16(602, 1); view.setUint16(604, 1); view.setUint32(608, 12);
    view.setUint16(612, format); view.setUint16(614, format === 0 ? 262 : 268);
    if (format === 0) bytes[618 + 128] = 1;
    else { view.setUint16(620, 129); view.setUint16(622 + 128 * 2, 1); }
    // Macintosh byte 128 names Adieresis. A symbolic subset uses the raw byte;
    // nonsymbolic WinAnsi and Differences must find that Macintosh glyph name.
    const code = encoding === "WinAnsiEncoding" ? 196 : encoding === "Differences" ? 65 : 128;
    const doc = PdfDocument.create(), page = doc.addPage([120, 80]);
    const font = cosDict({ Type: cosName("Font"), Subtype: cosName("TrueType"), BaseFont: cosName("Triangle"),
      ...(encoding === "subset" ? {} : { Encoding: encoding === "Differences"
        ? cosDict({ BaseEncoding: cosName("WinAnsiEncoding"), Differences: cosArray([cosNumber(code), cosName("Adieresis")]) })
        : cosName(encoding) }),
      FirstChar: cosNumber(code), Widths: cosArray([cosNumber(700)]),
      FontDescriptor: cosDict({ Flags: cosNumber(encoding === "subset" ? 4 : 32), FontFile2: doc.cos.allocateObject(cosStream(bytes)) }),
      ToUnicode: doc.cos.allocateObject(cosStream(new TextEncoder().encode(`1 beginbfchar <${code.toString(16)}> <005a> endbfchar`))),
    });
    dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({ F: doc.cos.allocateObject(font) }) }));
    page.setRawContentStream(`BT /F 40 Tf 10 10 Td <20${code.toString(16)}> Tj ET`);
    const display = page.evaluateDisplayList();
    expect(display.glyphs[0]!.outline?.segments ?? []).toEqual([]);
    expect(display.glyphs[1]!.unicode).toBe("Z");
    expect(display.glyphs[1]!.outline!.segments.filter(segment => segment.kind === "line")).toHaveLength(2);
    expect(display.glyphs[1]!.advanceWidth).toBeCloseTo(28);
    const bitmap = renderDisplayListToBitmap(display, { scale: 1 });
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", doc.save());
    const storage = { fs: fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
    const retained = await PdfRetainedDocument.open(source, storage);
    const backing = new PagedStorage({ fs: fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 2);
    try {
      const retainedPage = (await retained.pages().next()).value!;
      const operations = async function* () {
        for await (const event of retainedPage.evaluateSteps(storage, { imageStorage: backing })) if (!event.captured) yield event.operation;
      };
      expect(await renderOperationStreamWindow(display, operations, { x: 0, y: 0, width: bitmap.width, height: bitmap.height }, { scale: 1 })).toEqual(bitmap);
    } finally { await backing.close(); await retained.close(); await source.close(); }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  });
}


it("preserves TrueType outline pixels when drawing shared fonts in separate runs", () => {
  const fontBytes = triangleFont().bytes;
  const together = PdfDocument.create(), separate = PdfDocument.create();
  const fullPage = together.addPage([100, 100]), splitPage = separate.addPage([100, 100]);
  fullPage.drawText("AA", { font: together.embedFont(fontBytes), size: 20, x: 10, y: 30 });
  const font = separate.embedFont(fontBytes);
  splitPage.drawText("A", { font, size: 20, x: 10, y: 30 });
  splitPage.drawText("A", { font, size: 20, x: 24, y: 30 });
  const expected = PdfDocument.load(together.save()).getPage(0).renderToBitmap({ dpi: 72 });
  const actual = PdfDocument.load(separate.save()).getPage(0).renderToBitmap({ dpi: 72 });
  expect(actual.data.some((value, index) => index % 4 !== 3 && value < 128)).toBe(true);
  expect(actual).toEqual(expected);
});
