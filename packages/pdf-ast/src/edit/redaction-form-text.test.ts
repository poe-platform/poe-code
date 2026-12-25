import { expect, it } from "vitest";
import {
  PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, cosString,
  dictGet, dictSet, type PdfCosDict, type PdfCosNode, type SavePdfOptions,
} from "../index.js";
import { PdfMemoryBudget } from "../memory-budget.js";

const region = [25, 335, 90, 355] as const;
const content = "BT /F1 12 Tf 30 340 Td (SECRET) Tj 0 -40 Td (KEEP) Tj ET";

function form(doc: PdfDocument, text: string, resources?: PdfCosDict, matrix?: number[]) {
  return doc.cos.allocateObject(cosStream(new TextEncoder().encode(text), { dict: cosDict({
    Type: cosName("XObject"), Subtype: cosName("Form"),
    BBox: cosArray([0, 0, 300, 400].map(n => cosNumber(n))),
    Resources: resources, Matrix: matrix && cosArray(matrix.map(n => cosNumber(n))),
  }) }));
}

function fixture(nested = false, accessible = false) {
  const doc = PdfDocument.create();
  const page = doc.addPage([600, 500]);
  const resources = page.getResourcesDict();
  dictSet(resources, "Font", cosDict({ F1: cosDict({
    Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica"),
  }) }));
  const local = cosDict({ Font: dictGet(resources, "Font")! });
  if (accessible) dictSet(local, "Properties", cosDict({ P: doc.cos.allocateObject(cosDict({
    ActualText: cosString("SECRET accessibility"), Lang: cosString("en"),
  })) }));
  const inner = form(doc, accessible ? `/Span /P BDC ${content} EMC` : content, local);
  const outer = nested ? form(doc, "/Inner Do", cosDict({ XObject: cosDict({ Inner: inner }) }), [0, 1, -1, 0, 400, 0]) : inner;
  dictSet(resources, "XObject", cosDict({ Form: outer }));
  page.setRawContentStream(nested ? "q 1 0 0 1 10 20 cm /Form Do Q" : "/Form Do");
  return doc;
}

function values(doc: PdfDocument, roots = [...doc.cos.objects.values()].map(object => object.value)): string {
  const seen = new Set<PdfCosNode>();
  const pending = [...roots];
  const strings: string[] = [];
  while (pending.length) {
    const node = doc.cos.resolve(pending.pop()!);
    if (!node || seen.has(node)) continue;
    seen.add(node);
    if (node.kind === "string") strings.push(new TextDecoder().decode(node.bytes));
    else if (node.kind === "stream") {
      strings.push(new TextDecoder().decode(doc.cos.decodeStream(node)));
      pending.push(node.dict);
    } else if (node.kind === "dict") pending.push(...node.entries.map(entry => entry.value));
    else if (node.kind === "array") pending.push(...node.items);
  }
  return strings.join("\n");
}

// Recorded original MuPDF 1.28.6 expectations: a hit single/nested Form retains
// KEEP; the second, shared occurrence retains SECRET and KEEP. No native runner.
it.each<SavePdfOptions>([{}, { incremental: true }, { objectStreams: "generate" }])(
  "selectively removes Form text and obsolete bytes with save options %j", options => {
    const doc = PdfDocument.load(fixture(false, true).save());
    doc.getPage(0).redact(region);
    const saved = PdfDocument.load(doc.save(options));
    expect(saved.extractText()).toBe("KEEP");
    expect(values(saved)).not.toContain("SECRET");
    expect(saved.cos.revisions).toHaveLength(1);
    expect(saved.getPage(0).evaluateDisplayList().paths).toHaveLength(1);
  }
);

it("rewrites nested, rotated and translated Form occurrences", () => {
  const doc = PdfDocument.load(fixture(true).save());
  const before = doc.getPage(0).evaluateDisplayList().glyphs.slice(-4);
  doc.getPage(0).redact([55, 45, 75, 110]);
  const saved = PdfDocument.load(doc.save({ incremental: true }));
  expect(saved.extractText()).toBe("KEEP");
  expect(saved.getPage(0).evaluateDisplayList().glyphs).toEqual(before);
  expect(values(saved)).not.toContain("SECRET");
});

it("isolates the hit occurrence from a second placement and another page sharing resources", () => {
  const original = fixture();
  const first = original.getPage(0);
  first.setRawContentStream("/Form Do q 1 0 0 1 300 0 cm /Form Do Q");
  const second = original.addPage([600, 500]);
  dictSet(second.pageDict, "Resources", first.getResourcesDict());
  second.setRawContentStream("/Form Do");
  const doc = PdfDocument.load(original.save());
  const before = doc.getPage(1).evaluateDisplayList();
  doc.getPage(0).redact(region);
  const saved = PdfDocument.load(doc.save({ incremental: true }));
  const glyphs = saved.getPage(0).evaluateDisplayList().glyphs;
  expect(glyphs.filter(glyph => glyph.bbox[0] < 300).map(glyph => glyph.unicode).join("")).toBe("KEEP");
  expect(glyphs.filter(glyph => glyph.bbox[0] > 300).map(glyph => glyph.unicode).join("")).toBe("SECRETKEEP");
  expect(saved.getPage(1).evaluateDisplayList()).toEqual(before);
  const invocation = saved.getPage(0).getContentAst()[0]!;
  expect(invocation.kind).toBe("xobject");
  if (invocation.kind !== "xobject") throw new Error("Missing Form invocation");
  const xobjects = saved.cos.resolveDict(dictGet(saved.getPage(0).getResourcesDict(), "XObject"))!;
  expect(values(saved, [dictGet(xobjects, invocation.name)!])).not.toContain("SECRET");
});

it("evaluates Form text with inherited fonts, text state, and transforms", () => {
  const doc = fixture();
  const page = doc.getPage(0);
  const inner = form(doc, "BT 30 340 Td (SECRET) Tj 0 -40 Td (KEEP) Tj ET");
  dictSet(page.getResourcesDict(), "XObject", cosDict({ Form: inner }));
  page.setRawContentStream("BT /F1 12 Tf ET q 1 0 0 1 20 10 cm /Form Do Q");
  page.redact([45, 345, 110, 365]);
  const saved = PdfDocument.load(doc.save());
  expect(saved.extractText()).toBe("KEEP");
  expect(values(saved)).not.toContain("SECRET");
});

it("preserves glyph positions when redacting part of a Form text token", () => {
  const doc = fixture();
  const page = doc.getPage(0);
  dictSet(page.getResourcesDict(), "XObject", cosDict({ Form: form(doc,
    "BT /F1 12 Tf 30 340 Td (SECRET KEEP) Tj ET") }));
  const before = page.evaluateDisplayList().glyphs;
  page.redact([25, 335, before[5]!.bbox[2] - 0.01, 355]);
  const saved = PdfDocument.load(doc.save({ incremental: true }));
  const after = saved.getPage(0).evaluateDisplayList().glyphs;
  expect(after.map(glyph => glyph.unicode).join("")).toBe(" KEEP");
  expect(after.map(glyph => glyph.bbox)).toEqual(before.slice(6).map(glyph => glyph.bbox));
  expect(values(saved)).not.toContain("SECRET");
});

it("refuses recursive Forms without replacing page content", () => {
  const doc = fixture();
  const page = doc.getPage(0);
  const recursive = form(doc, "/Form Do", page.getResourcesDict());
  dictSet(page.getResourcesDict(), "XObject", cosDict({ Form: recursive }));
  const contents = dictGet(page.pageDict, "Contents");
  expect(() => page.redact(region)).toThrow("PDF Form nesting limit exceeded");
  expect(dictGet(page.pageDict, "Contents")).toBe(contents);
  expect(doc.cos.requiresFullRewrite).toBeFalsy();
});

it("admits occurrence trees against the existing memory budget before rewriting", () => {
  const original = fixture();
  original.getPage(0).setRawContentStream("/Form Do\n".repeat(40));
  const budget = new PdfMemoryBudget(512 * 1024);
  try {
    const doc = PdfDocument.load(original.save(), { memoryBudget: budget });
    const page = doc.getPage(0);
    const contents = dictGet(page.pageDict, "Contents");
    expect(() => page.redact(region)).toThrow("PDF working-memory byte limit exceeded");
    expect(dictGet(page.pageDict, "Contents")).toBe(contents);
    expect(doc.cos.requiresFullRewrite).toBeFalsy();
  } finally { budget.close(); }
  expect(budget.liveBytes).toBe(0);
});

it("refuses affected text in a soft mask that cannot be selectively rewritten", () => {
  const doc = fixture();
  const page = doc.getPage(0);
  const resources = page.getResourcesDict();
  const mask = form(doc, content, cosDict({ Font: dictGet(resources, "Font")! }));
  dictSet(resources, "ExtGState", cosDict({ GS: cosDict({ SMask: cosDict({ S: cosName("Luminosity"), G: mask }) }) }));
  page.setRawContentStream("/GS gs /Form Do");
  const contents = dictGet(page.pageDict, "Contents");
  expect(() => page.redact(region)).toThrow("Cannot safely rewrite redacted text");
  expect(dictGet(page.pageDict, "Contents")).toBe(contents);
  expect(doc.cos.requiresFullRewrite).toBeFalsy();
});

it.each([
  "BT /F1 12 Tf 7 Tr 30 340 Td (SECRET) Tj ET 0 0 300 400 re f",
  "25 335 65 20 re W f BT /F1 12 Tf 30 300 Td (KEEP) Tj ET",
])("refuses to remove clipping content that would change surviving paint: %s", text => {
  const doc = fixture();
  const page = doc.getPage(0);
  dictSet(page.getResourcesDict(), "XObject", cosDict({ Form: form(doc, text) }));
  const contents = dictGet(page.pageDict, "Contents");
  expect(() => page.redact(region)).toThrow("Cannot safely redact PDF clipping content");
  expect(dictGet(page.pageDict, "Contents")).toBe(contents);
  expect(doc.cos.requiresFullRewrite).toBeFalsy();
});
