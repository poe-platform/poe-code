import { expect, it } from "vitest";
import {
  PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, cosString,
  dictGet, dictSet, type PdfCosNode, type SavePdfOptions,
} from "../index.js";

const label = "PUBLIC SYNTH-4821 VISIBLE";
const partial = [90.02, 76, 197.048, 99] as const;
const full = [0, 0, 400, 200] as const;
const text = "BT /Helvetica 18 Tf 1 0 0 1 20 80 Tm (PUBLIC SYNTH-4821 VISIBLE) Tj ET";

function fixture(shape: "plain" | "inline" | "named") {
  const doc = PdfDocument.create();
  const page = doc.addPage([400, 200]);
  dictSet(page.getResourcesDict(), "Font", cosDict({
    Helvetica: cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica") }),
  }));
  const properties = doc.cos.allocateObject(cosDict({
    ActualText: doc.cos.allocateObject(cosString(label)), MCID: cosNumber(7), Lang: cosString("en"),
  }));
  if (shape === "named") dictSet(page.getResourcesDict(), "Properties", doc.cos.allocateObject(cosDict({ P1: properties })));
  page.setRawContentStream(shape === "plain" ? text : shape === "inline"
    ? `/Span << /ActualText (${label}) /MCID 7 /Lang (en) >> BDC ${text} EMC`
    : `/Span /P1 BDC ${text} EMC`);
  return doc;
}

function decodedValues(doc: PdfDocument): string {
  const values: string[] = [];
  const pending = [...doc.cos.objects.values()].map(object => object.value);
  while (pending.length) {
    const value: PdfCosNode = pending.pop()!;
    if (value.kind === "string") values.push(new TextDecoder().decode(value.bytes));
    else if (value.kind === "array") pending.push(...value.items);
    else if (value.kind === "dict") pending.push(...value.entries.map(entry => entry.value));
    else if (value.kind === "stream") {
      values.push(new TextDecoder().decode(doc.cos.decodeStream(value)));
      pending.push(value.dict);
    }
  }
  return values.join("\n");
}

for (const shape of ["plain", "inline", "named"] as const) {
  for (const region of [partial, full]) {
    it.each<SavePdfOptions>([{}, { incremental: true }, { objectStreams: "generate" }])(
      `removes ${shape} replacement text and saved data for ${region === partial ? "partial" : "full"} redaction with %j`, options => {
        const original = fixture(shape).save();
        const input = original.slice();
        const doc = PdfDocument.load(original);
        doc.getPage(0).redact(region);
        expect(doc.extractText()).not.toContain("SYNTH-4821");
        const saved = PdfDocument.load(doc.save(options));
        expect(saved.extractText()).not.toContain("SYNTH-4821");
        expect(decodedValues(saved)).not.toContain("SYNTH-4821");
        expect(saved.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""))
          .toBe(region === partial ? "PUBLIC VISIBLE" : "");
        expect(original).toEqual(input);
        expect(PdfDocument.load(original).extractText()).toContain(label);
        if (shape !== "plain") {
          const span = saved.getPage(0).getContentAst()[0]!;
          expect(span.kind).toBe("marked-content");
          if (span.kind !== "marked-content") throw new Error("Missing marked-content span");
          expect(span.mcid).toBe(7);
          expect(typeof span.properties).toBe("object");
          expect(dictGet(span.properties as ReturnType<typeof cosDict>, "Lang")).toMatchObject({ kind: "string" });
        }
      }
    );
  }
}

it("clears affected enclosing spans while preserving an untouched nested span", () => {
  const doc = fixture("inline"), page = doc.getPage(0);
  page.setRawContentStream(`/Span << /ActualText (outer SYNTH-4821) >> BDC q
    /Span << /ActualText (${label}) >> BDC ${text} EMC
    /Span << /ActualText (untouched accessible) >> BDC BT /Helvetica 18 Tf 20 140 Td (KEEP) Tj ET EMC Q EMC`);
  page.redact(partial);
  const saved = PdfDocument.load(doc.save());
  expect(decodedValues(saved)).not.toContain("SYNTH-4821");
  expect(saved.extractText()).toContain("untouched accessible");
  expect(saved.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""))
    .toBe("PUBLIC VISIBLEKEEP");
});

it("keeps untouched spans and their named property dictionaries intact", () => {
  const doc = fixture("named"), page = doc.getPage(0);
  page.redact([300, 150, 350, 180]);
  const saved = PdfDocument.load(doc.save());
  expect(saved.extractText()).toBe(label);
  expect(saved.getPage(0).getContentAst()[0]).toMatchObject({ properties: "P1" });
  expect(dictGet(saved.getPage(0).getResourcesDict(), "Properties")).toBeDefined();
});

it.each(["page", "form", "annotation", "point"])("preserves named properties still used by an untouched %s", use => {
  const doc = fixture("named"), first = doc.getPage(0);
  const shared = first.getResourcesDict();
  const properties = doc.cos.resolveDict(dictGet(shared, "Properties"))!;
  const originalProperty = doc.cos.resolveDict(dictGet(properties, "P1"))!;
  const originalEntries = [...originalProperty.entries];
  const second = doc.addPage([400, 200]);
  dictSet(second.pageDict, "Resources", shared);
  const content = `/Span /P1 BDC ${text} EMC`;
  if (use === "page") second.setRawContentStream(content);
  else if (use === "point") second.setRawContentStream("/Span /P1 DP");
  else {
    const form = doc.cos.allocateObject(cosStream(new TextEncoder().encode(content), { dict: cosDict({
      Type: cosName("XObject"), Subtype: cosName("Form"), BBox: cosArray(full.map(value => cosNumber(value))), Resources: shared,
    }) }));
    if (use === "form") {
      dictSet(shared, "XObject", cosDict({ Keep: form }));
      second.setRawContentStream("/Keep Do");
    } else dictSet(second.pageDict, "Annots", cosArray([cosDict({
      Type: cosName("Annot"), Subtype: cosName("Stamp"), Rect: cosArray(full.map(value => cosNumber(value))), AP: cosDict({ N: form }),
    })]));
  }
  first.redact(partial);
  const saved = PdfDocument.load(doc.save());
  expect(saved.getPage(0).extractText()).not.toContain("SYNTH-4821");
  expect(originalProperty.entries).toEqual(originalEntries);
  const retained = saved.cos.resolveDict(dictGet(saved.getPage(1).getResourcesDict(), "Properties"))!;
  const property = saved.cos.resolveDict(dictGet(retained, "P1"))!;
  expect(saved.cos.resolve(dictGet(property, "ActualText"))).toMatchObject({ kind: "string", bytes: new TextEncoder().encode(label) });
  if (use !== "point") expect(saved.getPage(1).extractText()).toContain(label);
});


it.each(["inline", "named"] as const)("clears every fragment of an affected %s span without changing a separate use", shape => {
  const doc = fixture(shape), page = doc.getPage(0);
  const property = shape === "inline" ? `<< /ActualText (${label}) >>` : "/P1";
  page.setRawContentStream(`/Span ${property} BDC
    BT /Helvetica 18 Tf 20 160 Td (BEFORE) Tj ET q ${text} Q
    BT /Helvetica 18 Tf 20 140 Td (AFTER) Tj ET EMC
    /Span ${property} BDC BT /Helvetica 18 Tf 20 120 Td (UNTOUCHED) Tj ET EMC`);
  page.redact(partial);
  const saved = PdfDocument.load(doc.save());
  const glyphs = saved.getPage(0).evaluateDisplayList().glyphs;
  expect(glyphs.filter(glyph => glyph.baselineY !== 120).every(glyph => glyph.actualText === undefined)).toBe(true);
  expect(glyphs.filter(glyph => glyph.baselineY === 120).every(glyph => glyph.actualText === label)).toBe(true);
  expect(glyphs.map(glyph => glyph.unicode).join("")).toBe("BEFOREPUBLIC VISIBLEAFTERUNTOUCHED");
});

it.each(["path", "image"])("removes accessibility text describing a redacted %s", kind => {
  const doc = fixture("inline"), page = doc.getPage(0);
  const paint = kind === "path" ? "90 76 100 23 re f" : "q 100 0 0 23 90 76 cm /Image Do Q";
  if (kind === "image") {
    const image = doc.cos.allocateObject(cosStream(new Uint8Array([255, 0, 0]), { dict: cosDict({
      Type: cosName("XObject"), Subtype: cosName("Image"), Width: cosNumber(1), Height: cosNumber(1),
      BitsPerComponent: cosNumber(8), ColorSpace: cosName("DeviceRGB"),
    }) }));
    dictSet(page.getResourcesDict(), "XObject", cosDict({ Image: image }));
  }
  page.setRawContentStream(`/Figure << /ActualText (SYNTH-4821) >> BDC ${paint} EMC`);
  page.redact(partial);
  expect(decodedValues(PdfDocument.load(doc.save()))).not.toContain("SYNTH-4821");
});
