import { expect, it } from "vitest";
import { PdfDocument, cosArray, cosDict, cosName, cosNull, cosNumber, cosRef, cosString, decodePdfString, dictGet, dictSet, type PdfCosNode } from "./index.js";

const numbers = (values: number[]) => cosArray(values.map(value => cosNumber(value)));

it("scales all page boxes about the origin without changing inherited or shared boxes", () => {
  const document = PdfDocument.create(), page = document.addPage(), sibling = document.addPage();
  const parent = document.cos.resolveDict(dictGet(page.dict, "Parent"))!;
  const media = numbers([-10, -20, 100, 200]), crop = numbers([5, 10, 95, 190]);
  page.dict.entries.splice(page.dict.entries.findIndex(entry => entry.key.decoded === "MediaBox"), 1);
  sibling.dict.entries.splice(sibling.dict.entries.findIndex(entry => entry.key.decoded === "MediaBox"), 1);
  dictSet(parent, "MediaBox", media); dictSet(parent, "CropBox", crop);
  for (const key of ["BleedBox", "TrimBox", "ArtBox"]) dictSet(page.dict, key, document.cos.allocateObject(crop));
  page.scale(2, 3);
  expect(page.getMediaBox()).toEqual([-20, -60, 200, 600]);
  for (const box of [page.getCropBox(), page.getBleedBox(), page.getTrimBox(), page.getArtBox()]) expect(box).toEqual([10, 30, 190, 570]);
  expect(sibling.getMediaBox()).toEqual([-10, -20, 100, 200]);
  expect(sibling.getCropBox()).toEqual([5, 10, 95, 190]);
  expect(dictGet(parent, "MediaBox")).toBe(media);
  expect(dictGet(parent, "CropBox")).toBe(crop);
  const output = PdfDocument.load(document.save()).getPage(0);
  expect(output.getMediaBox()).toEqual(page.getMediaBox());
  expect(output.getArtBox()).toEqual(page.getArtBox());
});

it.each(["widget", "parent", "form"])("scales effective %s text defaults and copies shared border styles", source => {
  const document = PdfDocument.create(), page = document.addPage(), sibling = document.addPage();
  const da = cosString("% keep /Fake 90 Tf\n/He#6cv 12 Tf .1 .2 .3 rg 0 Tc");
  const bs = cosDict({ S: cosName("D"), W: cosNumber(2), D: numbers([3, 1]) });
  const border = numbers([1, 2, 3]); border.items.push(numbers([4, 2]));
  const parent = cosDict({ FT: cosName("Tx"), T: cosString("record"), V: cosString("original"), Ff: cosNumber(0) });
  const parentRef = document.cos.allocateObject(parent);
  const form = cosDict({ Fields: cosArray([parentRef]) });
  dictSet(document.cos.resolveDict(document.cos.rootRef)!, "AcroForm", form);
  const widgets = [page, page, sibling].map(owner => {
    const widget = cosDict({ Subtype: cosName("Widget"), Rect: numbers([10, 20, 110, 40]), Parent: parentRef, P: owner.ref, BS: document.cos.allocateObject(bs), Border: document.cos.allocateObject(border) });
    if (source === "widget") dictSet(widget, "DA", da);
    return document.cos.allocateObject(widget);
  });
  dictSet(parent, "Kids", cosArray(widgets));
  if (source !== "widget") dictSet(source === "form" ? form : parent, "DA", da);
  const automatic = cosDict({ Subtype: cosName("Widget"), FT: cosName("Tx"), DA: cosString("/Helv 0 Tf 0 g"), BS: cosDict({ W: cosNumber(0) }), Rect: numbers([0, 0, 100, 20]) });
  const ink = cosDict({ Subtype: cosName("Ink"), Rect: numbers([10, 20, 30, 40]), InkList: cosArray([numbers([10, 20, 30, 40])]), BS: cosDict({ S: cosName("S") }) });
  const freeText = cosDict({ Subtype: cosName("FreeText"), Rect: numbers([0, 0, 80, 20]), DA: cosString("/Helv 10 Tf 0 g") });
  dictSet(page.dict, "Annots", cosArray([...widgets.slice(0, 2), automatic, ink, freeText]));
  dictSet(sibling.dict, "Annots", cosArray(widgets.slice(2)));
  page.scale(2, 2);
  for (const reference of widgets.slice(0, 2)) {
    const widget = document.cos.resolveDict(reference)!;
    const appearance = dictGet(widget, "DA")!;
    expect(appearance.kind).toBe("string");
    if (appearance.kind === "string") expect(decodePdfString(appearance)).toBe("% keep /Fake 90 Tf\n/He#6cv 24 Tf .1 .2 .3 rg 0 Tc");
    const style = document.cos.resolveDict(dictGet(widget, "BS"))!;
    expect(dictGet(style, "W")).toEqual(cosNumber(4));
    expect(dictGet(style, "D")).toEqual(numbers([6, 2]));
    expect(dictGet(widget, "Border")).toEqual(cosArray([cosNumber(2), cosNumber(4), cosNumber(6), numbers([8, 4])]));
  }
  expect(dictGet(bs, "W")).toEqual(cosNumber(2));
  expect(dictGet(bs, "D")).toEqual(numbers([3, 1]));
  expect(border.items.slice(0, 3)).toEqual(numbers([1, 2, 3]).items);
  expect(decodePdfString(da)).toContain("12 Tf");
  expect(dictGet(document.cos.resolveDict(widgets[2])!, "DA")).toBe(source === "widget" ? da : undefined);
  expect(dictGet(automatic, "DA")).toEqual(cosString("/Helv 0 Tf 0 g"));
  expect(dictGet(document.cos.resolveDict(dictGet(automatic, "BS"))!, "W")).toEqual(cosNumber(0));
  expect(dictGet(document.cos.resolveDict(dictGet(ink, "BS"))!, "W")).toEqual(cosNumber(2));
  expect(dictGet(freeText, "DA")).toEqual(cosString("/Helv 20 Tf 0 g"));
  const output = PdfDocument.load(document.save());
  const outputForm = output.cos.resolveDict(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "AcroForm"))!;
  const field = output.cos.resolveDict(output.cos.resolveArray(dictGet(outputForm, "Fields"))!.items[0])!;
  expect(dictGet(field, "V")).toMatchObject({ kind: "string", bytes: new TextEncoder().encode("original") });
  expect(dictGet(field, "Ff")).toMatchObject({ kind: "number", value: 0 });
  expect(output.cos.resolveArray(dictGet(field, "Kids"))!.items).toHaveLength(3);
});

it("scales local destinations once by their target page, preserving nulls, zoom and remote actions", () => {
  const document = PdfDocument.create(), first = document.addPage(), target = document.addPage();
  const catalog = document.cos.resolveDict(document.cos.rootRef)!;
  const xyz = cosArray([target.ref, cosName("XYZ"), cosNumber(60), cosNumber(300), cosNumber(1.25)]);
  const shared = document.cos.allocateObject(xyz);
  const remote = cosDict({ S: cosName("GoToR"), F: cosString("other.pdf"), D: shared });
  const link = cosDict({ Subtype: cosName("Link"), Dest: shared, A: cosDict({ S: cosName("GoTo"), D: shared, Next: remote }) });
  dictSet(first.dict, "Annots", cosArray([link]));
  dictSet(catalog, "OpenAction", shared);
  const outline = cosDict({ Title: cosString("target"), Dest: shared });
  dictSet(outline, "Next", outline); // Malformed cycles must terminate.
  dictSet(catalog, "Outlines", cosDict({ First: outline }));
  const views: [string, PdfCosNode[], PdfCosNode[]][] = [
    ["XYZ", [cosNull(), cosNumber(10), cosNumber(0)], [cosNull(), cosNumber(30), cosNumber(0)]],
    ["FitH", [cosNumber(10)], [cosNumber(30)]],
    ["FitBH", [cosNull()], [cosNull()]],
    ["FitV", [cosNumber(10)], [cosNumber(20)]],
    ["FitBV", [cosNumber(10)], [cosNumber(20)]],
    ["FitR", numbers([10, 20, 30, 40]).items, numbers([20, 60, 60, 120]).items],
    ["Fit", [], []], ["FitB", [], []],
  ];
  const legacy = cosDict(Object.fromEntries(views.map(([view, coordinates]) => [view, cosArray([target.ref, cosName(view), ...coordinates])])));
  dictSet(catalog, "Dests", legacy);
  const named = cosDict({ D: shared });
  const pairs = cosArray([cosString("target"), named]);
  dictSet(catalog, "Names", cosDict({ Dests: cosDict({ Kids: cosArray([cosDict({ Names: pairs })]) }) }));
  const stale = cosArray([cosRef(target.ref.objectNumber, target.ref.generationNumber + 1), cosName("XYZ"), cosNumber(60), cosNumber(300), cosNumber(1)]);
  dictSet(legacy, "stale", stale);
  const malformed = cosDict({}); dictSet(malformed, "D", malformed);
  dictSet(legacy, "malformed", malformed);
  first.scale(4, 4);
  expect(dictGet(link, "Dest")).toBe(shared);
  target.scale(2, 3);
  const expected = cosArray([target.ref, cosName("XYZ"), cosNumber(120), cosNumber(900), cosNumber(1.25)]);
  for (const node of [dictGet(link, "Dest"), dictGet(document.cos.resolveDict(dictGet(link, "A"))!, "D"), dictGet(catalog, "OpenAction"), dictGet(outline, "Dest"), dictGet(document.cos.resolveDict(pairs.items[1])!, "D")]) expect(document.cos.resolve(node)).toEqual(expected);
  for (const [view, , coordinates] of views) expect(document.cos.resolve(dictGet(legacy, view))).toEqual(cosArray([target.ref, cosName(view), ...coordinates]));
  expect(dictGet(remote, "D")).toBe(shared);
  expect(document.cos.resolve(shared)).toBe(xyz);
  expect(xyz.items.slice(2)).toEqual(numbers([60, 300, 1.25]).items);
  expect(dictGet(legacy, "stale")).toBe(stale);
  expect(dictGet(legacy, "malformed")).toBe(malformed);
  target.scale(0.5, 1 / 3);
  expect(document.cos.resolve(dictGet(link, "Dest"))).toEqual(xyz);
  // Remove the deliberately direct cycles before serialization.
  outline.entries.splice(outline.entries.findIndex(entry => entry.key.decoded === "Next"), 1);
  legacy.entries.splice(legacy.entries.findIndex(entry => entry.key.decoded === "malformed"), 1);
  const output = PdfDocument.load(document.save());
  const saved = output.cos.resolveArray(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "OpenAction"))!;
  expect(saved.items.slice(2).map(item => item.kind === "number" && item.value)).toEqual([60, 300, 1.25]);
});

it("uses vertical text sizing and area-preserving border widths for unequal axes", () => {
  const document = PdfDocument.create(), page = document.addPage([100, 200]);
  const widget = cosDict({ Subtype: cosName("Widget"), Rect: numbers([10, 20, 30, 40]), DA: cosString("/Helv 12 Tf"), BS: cosDict({ S: cosName("D") }) });
  const link = cosDict({ Subtype: cosName("Link"), Rect: numbers([10, 20, 30, 40]) });
  dictSet(page.dict, "Annots", cosArray([widget, link]));
  page.scale(2, 8);
  expect(dictGet(widget, "DA")).toEqual(cosString("/Helv 96 Tf"));
  const style = document.cos.resolveDict(dictGet(widget, "BS"))!;
  expect(dictGet(style, "W")).toEqual(cosNumber(4));
  expect(dictGet(style, "D")).toEqual(numbers([12]));
  expect(dictGet(link, "Border")).toEqual(numbers([0, 0, 4]));
  for (const box of [page.getMediaBox(), page.getCropBox(), page.getBleedBox(), page.getTrimBox(), page.getArtBox()]) expect(box).toEqual([0, 0, 200, 1600]);
});
