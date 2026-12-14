import { expect, it } from "vitest";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, dictGet, dictSet } from "./index.js";
import { drainWork } from "./work.js";

function form(names = ["Field"], shared = false): PdfDocument {
  const doc = PdfDocument.create();
  const fields = names.map(name => {
    const field = doc.cos.allocateObject(cosDict({
      FT: cosName("Tx"), T: cosString(name), V: cosString("START"), DV: cosString("DEFAULT"),
    }));
    const widgets = Array.from({ length: shared ? 2 : 1 }, () => {
      const page = doc.addPage([200, 100]);
      const properties = cosDict({
        Type: cosName("Annot"), Subtype: cosName("Widget"), P: page.ref,
        Rect: cosArray([10, 20, 190, 40].map(value => cosNumber(value))),
      });
      const widget = shared ? doc.cos.allocateObject(properties) : field;
      if (shared) dictSet(properties, "Parent", field);
      else for (const { key, value } of properties.entries) dictSet(doc.cos.resolveDict(field)!, key.decoded, value);
      dictSet(page.pageDict, "Annots", cosArray([widget]));
      return widget;
    });
    if (shared) dictSet(doc.cos.resolveDict(field)!, "Kids", cosArray(widgets));
    return field;
  });
  const font = doc.cos.allocateObject(cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Courier") }));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({
    Fields: cosArray(fields), DA: cosString("/Original 12 Tf 0 g"),
    DR: cosDict({ Font: cosDict({ Original: font }) }),
  }));
  return PdfDocument.load(doc.save());
}

function widgets(doc: PdfDocument) {
  const pages = doc.getPages();
  expect(new Set(pages.map(page => page.ref.objectNumber)).size).toBe(pages.length);
  const refs = pages.map(page => {
    const annotations = doc.cos.resolveArray(dictGet(page.pageDict, "Annots"))!;
    expect(annotations.items).toHaveLength(1);
    const ref = annotations.items[0]!;
    expect(ref.kind).toBe("ref");
    expect(dictGet(doc.cos.resolveDict(ref)!, "P")).toMatchObject({ kind: "ref", objectNumber: page.ref.objectNumber, generationNumber: page.ref.generationNumber });
    return ref;
  });
  expect(new Set(refs.map(ref => ref.kind === "ref" && ref.objectNumber)).size).toBe(pages.length);
  return refs.map(ref => doc.cos.resolveDict(ref)!);
}

async function roundtrip(doc: PdfDocument): Promise<PdfDocument> {
  const chunks = [];
  for await (const chunk of doc.saveStream()) chunks.push(chunk);
  const bytes = doc.save();
  expect(new Uint8Array(Buffer.concat(chunks))).toEqual(bytes);
  return PdfDocument.load(bytes);
}

it.each(["separate", "self", "populated", "batched"] as const)("keeps %s page copies independently fillable", async mode => {
  const source = form();
  const target = mode === "self" ? source : mode === "populated" ? form(["Field", "Field+1"]) : PdfDocument.create();
  if (mode === "separate") target.copyPagesFrom(source, [0]);
  target.copyPagesFrom(source, mode === "batched" ? [0, 0] : [0]);
  const names = mode === "populated" ? ["Field", "Field+1", "Field+2"] : ["Field", "Field+1"];
  expect(target.getFormFields().map(field => field.name)).toEqual(names);
  expect(target.getFormFields().map(field => [field.value, field.defaultValue])).toEqual(names.map(() => ["START", "DEFAULT"]));
  widgets(target);

  target.setFormField("Field", "FIRST");
  const saved = await roundtrip(target);
  expect(saved.getFormFields().map(field => field.value)).toEqual(names.map((_, index) => index === 0 ? "FIRST" : "START"));
  expect(widgets(saved).map(widget => saved.cos.resolve(dictGet(widget, "V")))).toMatchObject(names.map((_, index) => ({ kind: "string", bytes: cosString(index === 0 ? "FIRST" : "START").bytes })));
  saved.setFormField(names.at(-1)!, "LAST");
  expect(saved.getFormFields().map(field => field.value)).toEqual(names.map((_, index) => index === 0 ? "FIRST" : index === names.length - 1 ? "LAST" : "START"));
  if (mode !== "self") expect(source.getFormFields().map(field => [field.name, field.value])).toEqual([["Field", "START"]]);
});

it("preserves a shared field across pages in each generator copy and skips occupied suffixes", async () => {
  const source = form(["Field"], true);
  const target = form(["Field+1"]);
  drainWork(target.copyPagesFromSteps(source, [0, 1]));
  drainWork(target.copyPagesFromSteps(source, [0, 1]));
  expect(target.getFormFields().map(field => field.name)).toEqual(["Field+1", "Field", "Field+2"]);
  target.setFormField("Field", "FIRST");
  const saved = await roundtrip(target);
  expect(saved.getFormFields().map(field => [field.value, field.defaultValue])).toEqual([
    ["START", "DEFAULT"], ["FIRST", "DEFAULT"], ["START", "DEFAULT"],
  ]);
  const copied = widgets(saved).slice(1);
  const parents = copied.map(widget => dictGet(widget, "Parent"));
  expect(saved.cos.resolve(parents[0])).toBe(saved.cos.resolve(parents[1]));
  expect(saved.cos.resolve(parents[2])).toBe(saved.cos.resolve(parents[3]));
  expect(saved.cos.resolve(parents[0])).not.toBe(saved.cos.resolve(parents[2]));
  expect(parents.map(parent => saved.cos.resolve(dictGet(saved.cos.resolveDict(parent)!, "V")))).toMatchObject(
    ["FIRST", "FIRST", "START", "START"].map(value => ({ kind: "string", bytes: cosString(value).bytes })),
  );
  const catalog = saved.cos.resolveDict(saved.cos.rootRef)!;
  const acroform = saved.cos.resolveDict(dictGet(catalog, "AcroForm"))!;
  const resources = saved.cos.resolveDict(dictGet(acroform, "DR"))!;
  const fonts = saved.cos.resolveDict(dictGet(resources, "Font"))!;
  for (const [index, parent] of [parents[0], parents[2]].entries()) {
    const field = saved.cos.resolveDict(parent)!;
    expect(saved.cos.resolve(dictGet(field, "DA"))).toMatchObject({ kind: "string", bytes: cosString(`/Original_${index + 1} 12 Tf 0 g`).bytes });
    expect(dictGet(saved.cos.resolveDict(dictGet(fonts, `Original_${index + 1}`))!, "BaseFont")).toMatchObject({ kind: "name", decoded: "Courier" });
    expect(saved.cos.resolveArray(dictGet(field, "Kids"))!.items).toHaveLength(2);
  }
});

it("reserves incoming suffix names before renaming colliding roots", () => {
  const target = form();
  target.copyPagesFrom(form(["Field", "Field+1"]), [0, 1]);
  expect(target.getFormFields().map(field => field.name)).toEqual(["Field", "Field+2", "Field+1"]);
  target.setFormField("Field+2", "SECOND");
  expect(target.getFormFields().map(field => field.value)).toEqual(["START", "SECOND", "START"]);
});
