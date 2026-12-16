import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { cosArray, cosDict, cosName, cosNumber, cosString, decodePdfString, dictGet, dictSet, type PdfCosDict } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfMemoryBudget } from "../memory-budget.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { editRetainedDocument } from "./retained-graph.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";

const richValue = '<body xmlns="http://www.w3.org/1999/xhtml"><p style="color:#ff0000">OLD RICH VALUE</p></body>';

function input(rich = true): Uint8Array {
  const document = PdfDocument.create(), page = document.addPage([260, 100]);
  const fields = ["value", "untouched"].map((name, i) => document.cos.allocateObject(cosDict({
    FT: cosName("Tx"), T: cosString(name), V: cosString("OLD RICH VALUE"),
    ...(rich ? { RV: cosString(richValue), Ff: cosNumber(1 << 25) } : { Ff: cosNumber(0) }),
    Subtype: cosName("Widget"), P: page.ref, DA: cosString("/Helvetica 12 Tf 0 g"),
    Rect: cosArray([10, 10 + i * 40, 250, 40 + i * 40].map(v => cosNumber(v))),
  })));
  dictSet(page.pageDict, "Annots", cosArray(fields));
  dictSet(document.cos.resolveDict(document.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray(fields) }));
  return document.save();
}

function fields(document: PdfDocument): PdfCosDict[] {
  const catalog = document.cos.resolveDict(document.cos.rootRef)!;
  const form = document.cos.resolveDict(dictGet(catalog, "AcroForm"))!;
  return document.cos.resolveArray(dictGet(form, "Fields"))!.items.map(ref => document.cos.resolveDict(ref)!);
}

function appearance(document: PdfDocument, field: PdfCosDict): Uint8Array {
  const ap = document.cos.resolveDict(dictGet(field, "AP"))!;
  const normal = document.cos.resolve(dictGet(ap, "N"));
  if (normal?.kind !== "stream") throw new Error("Missing generated appearance");
  return document.cos.decodeStream(normal);
}

async function fill(bytes: Uint8Array, name: string, value: string, retained: boolean, richValue?: string): Promise<PdfDocument> {
  if (!retained) {
    const document = PdfDocument.load(bytes);
    document.setFormField(name, value);
    return PdfDocument.load(document.save());
  }
  const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024);
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", bytes);
  const storage = { fs, directory: "/scratch", memoryBudget };
  const source = await PdfFileSource.open(fs, "/input", { memoryBudget });
  const document = await PdfRetainedDocument.open(source, storage);
  try {
    const edited = await editRetainedDocument(document, storage, { formUpdates: [{ name, value, ...(richValue === undefined ? {} : { richValue }) }] });
    try {
      const chunks = []; for await (const chunk of saveRetainedDocumentChunks(edited.document, storage)) chunks.push(chunk);
      return PdfDocument.load(new Uint8Array(Buffer.concat(chunks)));
    } finally { await edited.close(); }
  } finally {
    await document.close(); await source.close();
    expect(await readFuseFile(fs, "/input")).toEqual(bytes);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    expect(memoryBudget.liveBytes).toBe(0);
    await fs.destroy();
  }
}

for (const retained of [false, true]) {
  it.each(["NEW PLAIN VALUE", "A & B < C", "OLD RICH VALUE"])(
    `plain-text fill uses V without an alternate RV (retained=${retained}): %s`, async value => {
      const bytes = input(), original = PdfDocument.load(bytes);
      expect(dictGet(fields(original)[0]!, "V")).toMatchObject({ kind: "string", bytes: cosString("OLD RICH VALUE").bytes });
      expect(dictGet(fields(original)[0]!, "RV")).toMatchObject({ kind: "string", bytes: cosString(richValue).bytes });
      const result = await fill(bytes, "value", value, retained);
      const [changed, untouched] = fields(result);
      expect(dictGet(changed!, "V")).toMatchObject({ kind: "string", bytes: cosString(value).bytes });
      // Plain-text updates deliberately discard optional rich markup, including
      // same-value updates, and keep the field's capabilities and appearance.
      expect(dictGet(changed!, "RV")).toBeUndefined();
      expect(dictGet(changed!, "Ff")).toMatchObject({ kind: "number", value: 1 << 25 });
      expect(dictGet(untouched!, "V")).toMatchObject({ kind: "string", bytes: cosString("OLD RICH VALUE").bytes });
      expect(dictGet(untouched!, "RV")).toMatchObject({ kind: "string", bytes: cosString(richValue).bytes });
      expect(dictGet(untouched!, "AP")).toBeUndefined();
      const plain = await fill(input(false), "value", value, retained);
      expect(dictGet(fields(plain)[0]!, "RV")).toBeUndefined();
      expect(dictGet(fields(plain)[0]!, "V")).toMatchObject({ kind: "string", bytes: cosString(value).bytes });
      expect(appearance(result, changed!)).toEqual(appearance(plain, fields(plain)[0]!));
      expect(new TextDecoder().decode(appearance(result, changed!))).toContain(`(${value}) Tj`);
    },
  );

  it(`refills copied rich fields independently (retained=${retained})`, async () => {
    const source = PdfDocument.load(input()), copied = PdfDocument.create();
    copied.copyPagesFrom(source, [0, 0]);
    const first = await fill(copied.save(), "value", "FIRST", retained);
    const before = fields(first).find(field => {
      const name = dictGet(field, "T");
      return name?.kind === "string" && decodePdfString(name) === "value+1";
    })!;
    expect(dictGet(before, "RV")).toMatchObject({ kind: "string", bytes: cosString(richValue).bytes });
    const second = await fill(first.save(), "value+1", "A & B < C", retained);
    const refilled = await fill(second.save(), "value", "LAST", retained);
    expect(refilled.getFormFields().map(field => [field.name, field.value])).toEqual([
      ["value", "LAST"], ["untouched", "OLD RICH VALUE"],
      ["value+1", "A & B < C"], ["untouched+1", "OLD RICH VALUE"],
    ]);
    for (const index of [0, 2]) expect(dictGet(fields(refilled)[index]!, "RV")).toBeUndefined();
    for (const index of [1, 3]) expect(dictGet(fields(refilled)[index]!, "RV")).toMatchObject({ kind: "string", bytes: cosString(richValue).bytes });
    expect(source.save()).toEqual(input());
  });
}

for (const name of ["value", "new"]) {
  it(`retained rich fill preserves markup for ${name} and plain refill clears it`, async () => {
    const markup = '<body><p><b>NEW</b></p></body>';
    const result = await fill(input(), name, "NEW", true, markup);
    const changed = fields(result).find(field => {
      const title = dictGet(field, "T");
      return title?.kind === "string" && decodePdfString(title) === name;
    })!;
    expect(dictGet(changed, "V")).toMatchObject({ kind: "string", bytes: cosString("NEW").bytes });
    expect(dictGet(changed, "RV")).toMatchObject({ kind: "string", bytes: cosString(markup).bytes });
    const refilled = await fill(result.save(), name, "PLAIN", true);
    expect(fields(refilled).filter(field => {
      const value = dictGet(field, "V");
      return value?.kind === "string" && decodePdfString(value) === "PLAIN";
    }).map(field => dictGet(field, "RV"))).toEqual([undefined]);
  });
}
