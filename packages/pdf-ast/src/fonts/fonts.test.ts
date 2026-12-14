import { describe, expect, it, vi } from "vitest";
import { cosArray, cosDict, cosName, cosNumber, cosRef, dictGet } from "../ast.js";
import { parseCosDocument } from "../cos/parser.js";
import { serializeCosDocument } from "../cos/writer.js";
import { generateToUnicodeCMap, parseToUnicodeCMap } from "./cmap.js";
import {
  buildFontEncodingDifferencesMap,
  decodeWinAnsiByte,
  encodeWinAnsiBytes,
  measureStandard14TextWidth,
  normalizeStandard14FontName,
  resolveGlyphNameOptional,
} from "./standard14.js";
import { PdfDocument } from "../document.js";
import { PdfError } from "../errors.js";
import { PdfMemoryBudget } from "../memory-budget.js";
import { createTrueTypeFontHandle } from "../canvas.js";
import { embedTrueTypeFontInCos, parseTrueTypeFont } from "./truetype.js";

function buildSyntheticTrueTypeBytes(): Uint8Array {
  const buf = new ArrayBuffer(256);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  // sfnt version 0x00010000, 5 tables: cmap, head, hhea, hmtx, maxp
  view.setUint32(0, 0x00010000, false);
  view.setUint16(4, 5, false);
  const writeRec = (idx: number, tag: string, off: number, len: number) => {
    const p = 12 + idx * 16;
    for (let i = 0; i < 4; i++) bytes[p + i] = tag.charCodeAt(i);
    view.setUint32(p + 8, off, false);
    view.setUint32(p + 12, len, false);
  };
  writeRec(0, "head", 92, 54);
  writeRec(1, "hhea", 148, 36);
  writeRec(2, "maxp", 184, 6);
  writeRec(3, "hmtx", 192, 8);
  writeRec(4, "cmap", 200, 44);

  // head (offset 92)
  view.setUint16(92 + 18, 1000, false); // unitsPerEm = 1000
  view.setInt16(92 + 36, 0, false);
  view.setInt16(92 + 38, -200, false);
  view.setInt16(92 + 40, 800, false);
  view.setInt16(92 + 42, 800, false);

  // hhea (offset 148)
  view.setInt16(148 + 4, 800, false); // ascender
  view.setInt16(148 + 6, -200, false); // descender
  view.setUint16(148 + 34, 2, false); // numOfLongHorMetrics = 2

  // maxp (offset 184)
  view.setUint16(184 + 4, 2, false); // numGlyphs = 2

  // hmtx (offset 192): gid 0 = 500, gid 1 = 650
  view.setUint16(192, 500, false);
  view.setUint16(196, 650, false);

  // cmap (offset 200): 1 subtable format 12 at +12 (offset 212)
  view.setUint16(200, 0, false);
  view.setUint16(202, 1, false);
  view.setUint16(204, 3, false); // platformID = 3
  view.setUint16(206, 10, false); // encodingID = 10
  view.setUint32(208, 12, false); // subtable rel offset
  view.setUint16(212, 12, false); // format 12
  view.setUint32(216, 28, false); // length
  view.setUint32(224, 1, false); // numGroups = 1
  view.setUint32(228, 65, false); // startCharCode 'A'
  view.setUint32(232, 65, false); // endCharCode 'A'
  view.setUint32(236, 1, false); // startGlyphID = 1

  return bytes;
}

describe("Layer 2 Fonts: Standard 14, ToUnicode CMap, and First-Party TrueType Engine", () => {
  it("preserves direct WinAnsi bytes, special mappings, and replacement characters", () => {
    const direct = Array.from({ length: 224 }, (_, index) => index + 32);
    expect([...encodeWinAnsiBytes(String.fromCodePoint(...direct))]).toEqual(direct);
    expect([...encodeWinAnsiBytes("€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ")]).toEqual([
      0x80, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x8b, 0x8c, 0x8e,
      0x91, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0x9b, 0x9c, 0x9e, 0x9f,
    ]);
    expect([...encodeWinAnsiBytes("\u0000\u001fĀ🙂")]).toEqual([63, 63, 63, 63]);
  });

  it("resolves Standard 14 metrics, WinAnsi encoding, and /Differences arrays", () => {
    expect(normalizeStandard14FontName("ABCDEF+Helvetica-Bold")).toBe("Helvetica-Bold");
    expect(measureStandard14TextWidth("Hello", "Courier", 10)).toBeCloseTo(30, 3);
    expect(decodeWinAnsiByte(0x80)).toBe("€");
    expect([...encodeWinAnsiBytes("€A")]).toEqual([0x80, 0x41]);

    const encDict = cosDict({
      Type: cosName("Encoding"),
      Differences: cosArray([cosNumber(65), cosName("Euro"), cosName("bullet")]),
    });
    const diffs = buildFontEncodingDifferencesMap(encDict);
    expect(diffs.get(65)).toBe("€");
    expect(diffs.get(66)).toBe("•");
  });

  it("round-trips /ToUnicode CMaps (beginbfchar & beginbfrange)", () => {
    const cidMap = new Map<number, string>([
      [1, "H"],
      [2, "e"],
      [3, "l"],
      [4, "o"],
    ]);
    const cmapStream = generateToUnicodeCMap(cidMap);
    const parsed = parseToUnicodeCMap(cmapStream);
    expect(parsed.isTwoByte).toBe(true);
    const decoded = parsed.decodeBytes(Uint8Array.from([0x00, 0x01, 0x00, 0x02, 0x00, 0x03, 0x00, 0x03, 0x00, 0x04]));
    expect(decoded.map(d => d.unicode).join("")).toBe("Hello");
  });

  it("parses TrueType (sfnt) tables and embeds Type0/CIDFontType2 into a COS document", () => {
    const ttfBytes = buildSyntheticTrueTypeBytes();
    const font = parseTrueTypeFont(ttfBytes);
    expect(font.unitsPerEm).toBe(1000);
    expect(font.getGlyphId(65)).toBe(1);
    expect(font.getAdvanceWidth1000(65)).toBe(650);
    expect(font.measureTextWidth("A", 20)).toBeCloseTo(13, 3);

    const baseBytes = serializeCosDocument({
      objects: [
        { objectNumber: 1, generationNumber: 0, value: cosDict({ Type: cosName("Catalog"), Pages: cosRef(2) }) },
        { objectNumber: 2, generationNumber: 0, value: cosDict({ Type: cosName("Pages"), Count: cosNumber(0), Kids: cosArray([]) }) },
      ],
      rootRef: cosRef(1),
    });
    const cosDoc = parseCosDocument(baseBytes);
    const { usedGlyphs } = font.encodeTextToCidHex("A");
    const fontRef = embedTrueTypeFontInCos(cosDoc, font, usedGlyphs);
    const embeddedDict = cosDoc.resolveDict(fontRef);
    expect(embeddedDict).toBeDefined();
    const descendant = cosDoc.resolveDict(cosDoc.resolveArray(dictGet(embeddedDict!, "DescendantFonts"))!.items[0])!;
    expect(dictGet(descendant, "Subtype")).toEqual(cosName("CIDFontType2"));
    expect(dictGet(descendant, "CIDToGIDMap")).toEqual(cosName("Identity"));
    const descriptor = cosDoc.resolveDict(dictGet(descendant, "FontDescriptor"))!;
    expect(dictGet(descriptor, "FontFile3")).toBeUndefined();
    const program = cosDoc.resolve(dictGet(descriptor, "FontFile2"));
    expect(program?.kind).toBe("stream");
    if (program?.kind !== "stream") throw new Error("Missing TrueType font stream");
    expect(dictGet(program.dict, "Subtype")).toBeUndefined();
    expect(cosDoc.decodeStream(program)).toEqual(font.bytes);
  });

  it("resolves Adobe glyph names, presentation-form ligatures vs .swash variants, uni/u sequences, and whole-font numeric heuristics", () => {
    expect(resolveGlyphNameOptional("fi")).toBe("fi");
    expect(resolveGlyphNameOptional("ffi")).toBe("ffi");
    expect(resolveGlyphNameOptional("fi.swash")).toBe("\ufb01");
    expect(resolveGlyphNameOptional("ffi.swash")).toBe("\ufb03");
    expect(resolveGlyphNameOptional("uniFB01")).toBe("\ufb01");
    expect(resolveGlyphNameOptional("f_f_i")).toBe("ffi");
    expect(resolveGlyphNameOptional("A.swash")).toBe("A");
    expect(resolveGlyphNameOptional("A_a")).toBe("Aa");
    expect(resolveGlyphNameOptional("A_unknown_B")).toBe("AB");
    expect(resolveGlyphNameOptional("Omega")).toBe("\u2126");

    expect(resolveGlyphNameOptional("uni00410042D8000043")).toBe("ABC");
    expect(resolveGlyphNameOptional("uni0041zzzz0042")).toBe("AB");
    expect(resolveGlyphNameOptional("uniD83DDE00")).toBeUndefined();
    expect(resolveGlyphNameOptional("uni00e9")).toBe("\u00e9");
    expect(resolveGlyphNameOptional("u1F600")).toBe("\u{1F600}");
    expect(resolveGlyphNameOptional("u110000")).toBeUndefined();
    expect(resolveGlyphNameOptional(".notdef")).toBe("");
    expect(resolveGlyphNameOptional("u0000")).toBe("");
    expect(resolveGlyphNameOptional("uni0000")).toBe("");

    const numericEnc = cosDict({
      Type: cosName("Encoding"),
      Differences: cosArray([
        cosNumber(1),
        cosName("a65"),
        cosName("66"),
        cosName("zz67"),
        cosName("a68--"),
      ]),
    });
    const numDiffs = buildFontEncodingDifferencesMap(numericEnc);
    expect(numDiffs.get(1)).toBe("A");
    expect(numDiffs.get(2)).toBe("B");
    expect(numDiffs.get(3)).toBe("C");
    expect(numDiffs.get(4)).toBe("D");

    const hexNumericEnc = cosDict({
      Type: cosName("Encoding"),
      Differences: cosArray([cosNumber(5), cosName("A4F"), cosName("50")]),
    });
    const hexDiffs = buildFontEncodingDifferencesMap(hexNumericEnc);
    expect(hexDiffs.get(5)).toBe("O");
    expect(hexDiffs.get(6)).toBe("P");

    const nonNumericEnc = cosDict({
      Type: cosName("Encoding"),
      Differences: cosArray([cosNumber(65), cosName("a65")]),
    });
    const disabledDiffs = buildFontEncodingDifferencesMap(nonNumericEnc);
    expect(disabledDiffs.has(65)).toBe(false);
  });
});

it("embeds advance widths for glyph IDs above 511", async () => {
  const { PdfDocument } = await import("../index.js");
  const bytes = buildSyntheticTrueTypeBytes();
  const view = new DataView(bytes.buffer);
  view.setUint16(188, 600); // maxp.numGlyphs; trailing hmtx glyphs inherit width 650.
  view.setUint32(236, 599); // The format-12 cmap maps A to glyph 599.
  const doc = PdfDocument.create(), page = doc.addPage([100, 100]);
  const font = doc.embedFont(bytes);
  page.drawText("AA", { font, size: 20, x: 10, y: 30 });
  const loaded = PdfDocument.load(doc.save());
  const glyphs = loaded.getPage(0).evaluateDisplayList().glyphs;
  expect(loaded.extractText()).toBe("AA");
  expect(glyphs[0]!.charCode).toBe(599);
  expect(glyphs[1]!.matrix[4] - glyphs[0]!.matrix[4]).toBeCloseTo(13);
});


it("looks up compact TrueType character ranges without expanding a character map", () => {
  const bytes = buildSyntheticTrueTypeBytes();
  const view = new DataView(bytes.buffer);
  view.setUint32(228, 0x10000, false);
  view.setUint32(232, 0x1ffff, false);
  const original = Map.prototype.set; let entries = 0;
  const spy = vi.spyOn(Map.prototype, "set").mockImplementation(function(this: Map<unknown, unknown>, key: unknown, value: unknown) {
    if (typeof key === "number") entries++;
    return original.call(this, key, value);
  });
  let font: ReturnType<typeof parseTrueTypeFont>;
  try { font = parseTrueTypeFont(bytes); }
  finally { spy.mockRestore(); }
  expect(entries).toBe(0);
  expect(font.getGlyphId(0x10000)).toBe(1);
  expect(font.getGlyphId(0x1ffff)).toBe(65536);
  expect(font.getGlyphId(0x20000)).toBe(0);
});

it("preserves last-wins lookup for overlapping TrueType ranges", () => {
  const bytes = buildSyntheticTrueTypeBytes(); const view = new DataView(bytes.buffer);
  view.setUint32(224, 2, false);
  view.setUint32(232, 70, false);
  view.setUint32(240, 66, false); view.setUint32(244, 68, false); view.setUint32(248, 10, false);
  const font = parseTrueTypeFont(bytes);
  expect([65, 66, 68, 69, 70, 71].map(cp => font.getGlyphId(cp))).toEqual([1, 10, 12, 5, 6, 0]);
});


it("retains format-4 overlap fallback for zero and out-of-bounds glyphs", () => {
  const bytes = buildSyntheticTrueTypeBytes(); const view = new DataView(bytes.buffer);
  view.setUint16(188, 10, false);
  view.setUint16(212, 4, false); view.setUint16(218, 6, false);
  for (const [offset, values] of [[226, [67, 68, 65535]], [234, [65, 66, 65535]], [240, [65472, 0, 1]], [246, [0, 6, 0]]] as const) {
    values.forEach((value, index) => view.setUint16(offset + index * 2, value, false));
  }
  view.setUint16(254, 9, false);
  const font = parseTrueTypeFont(bytes);
  expect([64, 65, 66, 67, 68, 65535, 65.5].map(cp => font.getGlyphId(cp))).toEqual([0, 1, 9, 3, 0, 0, 0]);
});

it("uses logarithmic reads for ordered TrueType character ranges", () => {
  const bytes = new Uint8Array(228 + 1024 * 12);
  bytes.set(buildSyntheticTrueTypeBytes()); const view = new DataView(bytes.buffer);
  view.setUint32(224, 1024, false);
  for (let index = 0; index < 1024; index++) {
    view.setUint32(228 + index * 12, index * 2, false);
    view.setUint32(232 + index * 12, index * 2, false);
    view.setUint32(236 + index * 12, index + 1, false);
  }
  const font = parseTrueTypeFont(bytes);
  const original = DataView.prototype.getUint32; let reads = 0;
  const spy = vi.spyOn(DataView.prototype, "getUint32").mockImplementation(function(this: DataView, offset: number, littleEndian?: boolean) {
    reads++; return original.call(this, offset, littleEndian);
  });
  let glyph: number;
  try { glyph = font.getGlyphId(2046); }
  finally { spy.mockRestore(); }
  expect(glyph).toBe(1024); expect(reads).toBeLessThan(40);
});

it.each(["Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique"] as const)(
  "serializes %s advances so PDF readers agree with measured Unicode widths", async name => {
    const { PdfDocument } = await import("../index.js");
    const doc = PdfDocument.create(), page = doc.addPage();
    const font = doc.embedStandardFont(name);
    page.drawText("café € naïve élève", {font, size: 11, x: 54, y: 720});
    expect(font.widthOfTextAtSize("€", 11)).toBeCloseTo(6.116, 6);
    const loaded = PdfDocument.load(doc.save());
    const resources = loaded.cos.resolveDict(dictGet(loaded.getPage(0).getResourcesDict(), "Font"))!;
    const definition = loaded.cos.resolveDict(resources.entries[0]!.value)!;
    expect(dictGet(definition, "FirstChar")).toMatchObject({kind: "number", value: 32});
    expect(dictGet(definition, "LastChar")).toMatchObject({kind: "number", value: 255});
    const widths = loaded.cos.resolveArray(dictGet(definition, "Widths"))!;
    expect(widths.items).toHaveLength(224);
    expect(widths.items[0x80 - 32]).toMatchObject({kind: "number", value: 556});
    expect(widths.items[0xe9 - 32]).toMatchObject({kind: "number", value: 556});
  }
);


it.each(["", "0 0 m 10 10 l S"])("rejects unsupported custom-font text without changing page state (%j)", content => {
  const memoryBudget = new PdfMemoryBudget(16777216);
  try {
    const doc = PdfDocument.create({ memoryBudget }), page = doc.addPage([200, 100]);
    page.setRawContentStream(content);
    const font = doc.embedFont(buildSyntheticTrueTypeBytes());
    const before = doc.save(), ast = page.getContentAst(), nodes = structuredClone(ast);
    const objects = structuredClone(doc.cos.objects), liveBytes = memoryBudget.liveBytes;
    for (const [text, character, codePoint] of [["BCD", "B", "0042"], ["AAB", "B", "0042"], ["AA🙂", "🙂", "1F642"]] as const) {
      expect(() => page.drawText(text, { font, x: 10, y: 30 })).toThrowError(new PdfError(
        "E_CAPABILITY", `Custom font does not support character "${character}" (U+${codePoint})`,
      ));
      try { page.drawText(text, { font, x: 10, y: 30 }); }
      catch (error) { expect(error).toMatchObject({ name: "PdfError", code: "E_CAPABILITY" }); }
      expect(page.getContentAst()).toBe(ast);
      expect(page.getContentAst()).toEqual(nodes);
      expect(doc.cos.objects).toEqual(objects);
      expect(memoryBudget.liveBytes).toBe(liveBytes);
    }
    expect(doc.save()).toEqual(before);
    page.drawText("AA", { font, size: 20, x: 10, y: 30 });
    const control = PdfDocument.create(), controlPage = control.addPage([200, 100]);
    controlPage.setRawContentStream(content);
    controlPage.drawText("AA", { font: control.embedFont(buildSyntheticTrueTypeBytes()), size: 20, x: 10, y: 30 });
    expect(doc.save()).toEqual(control.save());
    const loaded = PdfDocument.load(doc.save()), glyphs = loaded.getPage(0).evaluateDisplayList().glyphs;
    expect(loaded.extractText()).toBe("AA");
    expect(glyphs[1]!.matrix[4] - glyphs[0]!.matrix[4]).toBeCloseTo(13);
  } finally { memoryBudget.close(); }
});

it("validates the whole custom-font run before charging the caller's allocation budget", () => {
  const onAllocation = vi.fn();
  const font = parseTrueTypeFont(buildSyntheticTrueTypeBytes(), { onAllocation });
  onAllocation.mockClear();
  for (const text of ["B", "AAB", "AA🙂", "AAB"]) {
    expect(() => font.encodeTextToCidHex(text)).toThrowError(PdfError);
    expect(onAllocation).not.toHaveBeenCalled();
  }
  expect(font.encodeTextToCidHex("AA")).toEqual({
    hexBytes: new Uint8Array([0, 1, 0, 1]), usedGlyphs: new Map([[1, "A"]]),
  });
  expect(onAllocation).toHaveBeenCalledExactlyOnceWith(384);
  onAllocation.mockImplementation(() => { throw new PdfError("E_LIMIT", "Font allocation denied"); });
  expect(() => font.encodeTextToCidHex("A")).toThrow("Font allocation denied");
});

describe("shared embedded TrueType fonts", () => {
  function fonts(doc: PdfDocument) {
    return [...doc.cos.objects.values()].flatMap(({ value }) => {
      const subtype = value.kind === "dict" ? dictGet(value, "Subtype") : undefined;
      return value.kind === "dict" && subtype?.kind === "name" && subtype.decoded === "Type0" ? [value] : [];
    });
  }

  function programs(doc: PdfDocument) {
    return [...doc.cos.objects.values()].filter(({ value }) =>
      value.kind === "stream" && dictGet(value.dict, "Length1"));
  }

  it("reuses one resource and program for repeated words and spaces across pages", () => {
    const doc = PdfDocument.create(), bytes = buildSyntheticTrueTypeBytes(), view = new DataView(bytes.buffer);
    view.setUint16(188, 3); // Space has a real glyph, not .notdef.
    view.setUint32(224, 2);
    view.setUint32(240, 32); view.setUint32(244, 32); view.setUint32(248, 2);
    const original = bytes.slice(), font = doc.embedFont(bytes), page = doc.addPage([200, 100]);
    page.drawText("A", { font, x: 10, y: 70 });
    const firstSize = doc.save().length, firstObjects = doc.cos.objects.size;
    for (let i = 0; i < 16; i++) page.drawText(i % 2 ? " " : "A", { font, x: 10 + i * 8, y: 50 });
    expect(doc.cos.objects.size).toBe(firstObjects);
    doc.addPage([200, 100]).drawText("A A", { font, x: 10, y: 50 });
    const loaded = PdfDocument.load(doc.save());
    expect(fonts(loaded)).toHaveLength(1);
    expect(programs(loaded)).toHaveLength(1);
    expect(doc.save().length - firstSize).toBeLessThan(1500);
    expect(loaded.getPage(1).evaluateDisplayList().glyphs.map(g => g.unicode).join("")).toBe("A A");
    expect(bytes).toEqual(original);
  });

  it("extends ToUnicode for later runs and pages without changing earlier text", () => {
    const bytes = buildSyntheticTrueTypeBytes(), view = new DataView(bytes.buffer);
    view.setUint16(188, 4); // B and space have glyphs two and three, retaining the last advance width.
    view.setUint32(232, 66);
    view.setUint32(224, 2);
    view.setUint32(240, 32); view.setUint32(244, 32); view.setUint32(248, 3);
    const doc = PdfDocument.create(), font = doc.embedFont(bytes);
    doc.addPage([200, 100]).drawText("A", { font, x: 10, y: 50 });
    expect(PdfDocument.load(doc.save()).extractText()).toBe("A");
    doc.addPage([200, 100]).drawText("B ", { font, x: 10, y: 50 });
    const loaded = PdfDocument.load(doc.save()), resources = fonts(loaded);
    expect(resources).toHaveLength(1);
    const cmap = loaded.cos.resolve(dictGet(resources[0]!, "ToUnicode"));
    if (cmap?.kind !== "stream") throw new Error("Missing ToUnicode");
    expect(parseToUnicodeCMap(loaded.cos.decodeStream(cmap)).decodeBytes(new Uint8Array([0, 1, 0, 2, 0, 3])).map(g => g.unicode)).toEqual(["A", "B", " "]);
    expect(loaded.getPage(0).evaluateDisplayList().glyphs[0]!.unicode).toBe("A");
  });

  it("shares identical program bytes while retaining custom advance widths", () => {
    const doc = PdfDocument.create(), bytes = buildSyntheticTrueTypeBytes();
    const normal = parseTrueTypeFont(bytes), wide = { ...parseTrueTypeFont(bytes.slice()), getAdvanceWidthUnits: () => 900 };
    const page = doc.addPage([200, 100]);
    for (const [index, font] of [normal, wide].entries()) {
      const handle = createTrueTypeFontHandle(font);
      page.drawText("AA", { font: handle, size: 20, x: 10, y: 70 - index * 30 });
      page.drawText("A", { font: handle, size: 20, x: 80, y: 70 - index * 30 });
    }
    const loaded = PdfDocument.load(doc.save()), glyphs = loaded.getPage(0).evaluateDisplayList().glyphs;
    expect(glyphs[1]!.matrix[4] - glyphs[0]!.matrix[4]).toBeCloseTo(13);
    expect(glyphs[4]!.matrix[4] - glyphs[3]!.matrix[4]).toBeCloseTo(18);
    expect(fonts(loaded)).toHaveLength(2);
    expect(programs(loaded)).toHaveLength(1);
  });

  it("keeps conflicting glyph mappings separate while sharing their program", () => {
    const bytes = buildSyntheticTrueTypeBytes(), view = new DataView(bytes.buffer);
    // B and C both map to the same supported glyph.
    view.setUint32(228, 66); view.setUint32(232, 66);
    view.setUint32(224, 2);
    view.setUint32(240, 67); view.setUint32(244, 67); view.setUint32(248, 1);
    const doc = PdfDocument.create(), font = doc.embedFont(bytes), page = doc.addPage([200, 100]);
    for (const [index, text] of ["B", "C", "B", "C"].entries()) page.drawText(text, { font, x: 10, y: 80 - index * 20 });
    const loaded = PdfDocument.load(doc.save());
    expect(loaded.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode)).toEqual(["B", "C", "B", "C"]);
    expect(fonts(loaded)).toHaveLength(2);
    expect(programs(loaded)).toHaveLength(1);
  });

  it("keeps different face programs and document ownership separate", () => {
    const bytes = buildSyntheticTrueTypeBytes(), boldBytes = bytes.slice();
    new DataView(boldBytes.buffer).setUint16(196, 800);
    const regular = createTrueTypeFontHandle(parseTrueTypeFont(bytes));
    const bold = createTrueTypeFontHandle(parseTrueTypeFont(boldBytes));
    for (let i = 0; i < 2; i++) {
      const doc = PdfDocument.create(), page = doc.addPage([200, 100]);
      for (const [index, font] of [regular, bold, regular, bold].entries()) page.drawText("AA", { font, x: 10, y: 80 - index * 20 });
      const loaded = PdfDocument.load(doc.save());
      expect(programs(loaded)).toHaveLength(2);
      expect(fonts(loaded)).toHaveLength(2);
      expect(loaded.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join("")).toBe("AAAAAAAA");
    }
  });
});
