import { expect, it } from "vitest";
import {
  PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream,
  dictGet, dictSet, type PdfCosDict, type SavePdfOptions,
} from "../index.js";

const region = [75, 45, 105, 75] as const;
const rectangle = "1 0 0 rg 20 30 140 60 re f";

function addForm(doc: PdfDocument, content: string, entries: PdfCosDict = cosDict({})) {
  return doc.cos.allocateObject(cosStream(new TextEncoder().encode(content), {
    dict: { kind: "dict", entries: [
      ...cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"),
        BBox: cosArray([0, 0, 200, 200].map(n => cosNumber(n))),
      }).entries,
      ...entries.entries,
    ] },
  }));
}

function fixture(content = rectangle) {
  const doc = PdfDocument.create();
  const page = doc.addPage([400, 240]);
  dictSet(page.getResourcesDict(), "XObject", cosDict({ Paint: addForm(doc, content) }));
  page.setRawContentStream("/Paint Do");
  return doc;
}

function decodedStreams(doc: PdfDocument): string {
  return [...doc.cos.objects.values()].flatMap(({ value }) =>
    value.kind === "stream" ? [new TextDecoder().decode(doc.cos.decodeStream(value))] : []
  ).join("\n");
}

for (const placement of ["direct", "form"] as const) {
  it.each([
    ["rectangle", rectangle],
    ["negative rectangle", "1 0 0 rg 160 90 -140 -60 re f"],
    ["horizontal stroke", "1 0 0 RG 12 w 20 60 m 160 60 l S"],
    ["vertical stroke", "1 0 0 RG 12 w 90 20 m 90 100 l S"],
    ["diagonal stroke", "1 0 0 RG 12 w 20 20 m 160 100 l S"],
  ])(`removes intersecting %s in a ${placement} placement`, (_name, content) => {
    const original = fixture(content);
    if (placement === "direct") original.getPage(0).setRawContentStream(content);
    const doc = PdfDocument.load(original.save());
    expect(doc.getPage(0).evaluateDisplayList().paths).toHaveLength(1);
    doc.getPage(0).redact(region);
    const saved = PdfDocument.load(doc.save());
    const paths = saved.getPage(0).evaluateDisplayList().paths;
    expect(paths).toHaveLength(1);
    expect(paths[0]!.fillColor).toEqual({ r: 0, g: 0, b: 0 });
    expect(saved.cos.resolveDict(dictGet(saved.getPage(0).getResourcesDict(), "XObject"))?.entries ?? []).toHaveLength(0);
  });
}

it.each([false, true])("removes nested transformed Forms (captured transparency groups: %s)", grouped => {
  const doc = PdfDocument.create();
  const page = doc.addPage([240, 240]);
  const group = grouped ? { Group: cosDict({ S: cosName("Transparency"), I: { kind: "boolean", value: true } }) } : {};
  const inner = addForm(doc, rectangle, cosDict(group));
  const outer = addForm(doc, "q /Inner Do Q", cosDict({
    ...group,
    Matrix: cosArray([0, 1, -1, 0, 120, 0].map(n => cosNumber(n))),
    Resources: cosDict({ XObject: cosDict({ Inner: inner }) }),
  }));
  dictSet(page.getResourcesDict(), "XObject", cosDict({ Outer: outer }));
  page.setRawContentStream("q 1 0 0 1 30 10 cm /Outer Do Q");
  const loaded = PdfDocument.load(doc.save());
  const before = loaded.getPage(0).evaluateDisplayList();
  expect(before.paths).toHaveLength(1);
  expect(before.operations![0]!.kind).toBe(grouped ? "group" : "path");
  loaded.getPage(0).redact([75, 85, 105, 115]);
  const saved = PdfDocument.load(loaded.save());
  expect(saved.getPage(0).evaluateDisplayList().paths).toHaveLength(1);
  expect(decodedStreams(saved)).not.toContain(rectangle);
  expect(saved.cos.resolveDict(dictGet(saved.getPage(0).getResourcesDict(), "XObject"))?.entries ?? []).toHaveLength(0);
});

it("keeps transforms established inside marked content when rewriting Form paths", () => {
  const doc = PdfDocument.load(fixture(`/Span BMC 1 0 0 1 100 0 cm EMC ${rectangle}`).save());
  doc.getPage(0).redact([175, 45, 205, 75]);
  const saved = PdfDocument.load(doc.save({ incremental: true }));
  expect(saved.getPage(0).evaluateDisplayList().paths).toHaveLength(1);
  expect(decodedStreams(saved)).not.toContain(rectangle);
});

it.each<SavePdfOptions>([{}, { incremental: true }, { objectStreams: "generate" }, { normalizeContent: true }])(
  "removes hit Form paths and enclosing ActualText while keeping disjoint paint with save options %j", options => {
    const original = fixture(`${rectangle} 0 0 1 rg 170 100 10 10 re f`);
    original.getPage(0).setRawContentStream("/Figure << /ActualText (PRIVATE-GEOMETRY) >> BDC /Paint Do EMC");
    const doc = PdfDocument.load(original.save());
    doc.getPage(0).redact(region);
    const saved = PdfDocument.load(doc.save(options));
    const paths = saved.getPage(0).evaluateDisplayList().paths;
    expect(paths).toHaveLength(2);
    expect(paths[0]!.fillColor).toEqual({ r: 0, g: 0, b: 1 });
    expect(decodedStreams(saved)).not.toContain(rectangle);
    expect(decodedStreams(saved)).not.toContain("PRIVATE-GEOMETRY");
    expect(saved.cos.revisions).toHaveLength(1);
  }
);

it.each([
  ["disjoint painted path", "1 0 0 rg 10 10 10 10 re f", 1],
  ["unpainted intersecting path", "20 30 140 60 re n", 0],
] as const)("keeps a Form with a %s despite its intersecting BBox", (_name, content, paints) => {
  const doc = PdfDocument.load(fixture(content).save());
  const before = doc.getPage(0).evaluateDisplayList().paths;
  doc.getPage(0).redact(region);
  const saved = PdfDocument.load(doc.save());
  const paths = saved.getPage(0).evaluateDisplayList().paths;
  expect(paths).toHaveLength(paints + 1);
  if (paints) expect(paths[0]).toEqual(before[0]);
  expect(dictGet(saved.getPage(0).getResourcesDict(), "XObject")).toBeDefined();
  expect(decodedStreams(saved)).toContain(content);
});

it("preserves unaffected placements and another page sharing the Form resources", () => {
  const original = fixture();
  const first = original.getPage(0);
  first.setRawContentStream("/Paint Do q 1 0 0 1 200 0 cm /Paint Do Q");
  const second = original.addPage([400, 240]);
  dictSet(second.pageDict, "Resources", first.getResourcesDict());
  second.setRawContentStream("/Paint Do");
  const doc = PdfDocument.load(original.save());
  const before = doc.getPage(0).evaluateDisplayList().paths;
  const otherPage = doc.getPage(1).evaluateDisplayList();
  doc.getPage(0).redact(region);
  const saved = PdfDocument.load(doc.save());
  expect(saved.getPage(0).evaluateDisplayList().paths).toHaveLength(2);
  expect(saved.getPage(0).evaluateDisplayList().paths[0]).toEqual(before[1]);
  expect(saved.getPage(1).evaluateDisplayList()).toEqual(otherPage);
  expect(decodedStreams(saved)).toContain(rectangle);
  saved.getPage(0).redact([275, 45, 305, 75]);
  const final = PdfDocument.load(saved.save());
  expect(final.cos.resolveDict(dictGet(final.getPage(0).getResourcesDict(), "XObject"))?.entries ?? []).toHaveLength(0);
  expect(final.getPage(1).evaluateDisplayList()).toEqual(otherPage);
});
