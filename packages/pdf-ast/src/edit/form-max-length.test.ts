import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { cosArray, cosDict, cosName, cosNumber, cosString, decodePdfString, dictGet, dictSet, type PdfCosDict } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfMemoryBudget } from "../memory-budget.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { parseFormDataBytes } from "./forms.js";
import { parseRetainedFormData } from "./retained-form-data.js";
import { editRetainedDocument } from "./retained-graph.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";

const names = ["direct", "group.inherited", "group.override", "comb", "unlimited"];

function input(): Uint8Array {
  const document = PdfDocument.create(), page = document.addPage([260, 300]);
  const parent = document.cos.allocateObject(cosDict({ T: cosString("group"), FT: cosName("Tx"), MaxLen: cosNumber(5) }));
  const fields = [...names, "untouched"].map((name, i) => document.cos.allocateObject(cosDict({
    FT: cosName("Tx"), T: cosString(name.split(".").at(-1)!), V: cosString("OLD"), DV: cosString("DEFAULT"),
    ...(i === 1 || i === 2 ? { Parent: parent } : {}),
    ...(i === 1 || i === 4 ? {} : { MaxLen: cosNumber(i === 2 ? 8 : 5) }),
    Ff: cosNumber(i === 3 ? 1 << 24 : 0),
    Subtype: cosName("Widget"), P: page.ref, DA: cosString("/Helvetica 12 Tf 0 g"),
    Rect: cosArray([10, 10 + i * 45, 250, 40 + i * 45].map(v => cosNumber(v))),
  })));
  dictSet(document.cos.resolveDict(parent)!, "Kids", cosArray([fields[1]!, fields[2]!]));
  dictSet(page.pageDict, "Annots", cosArray(fields));
  dictSet(document.cos.resolveDict(document.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([fields[0]!, parent, ...fields.slice(3)]) }));
  return document.save();
}

function widgets(document: PdfDocument): PdfCosDict[] {
  return document.cos.resolveArray(dictGet(document.getPage(0).pageDict, "Annots"))!.items.map(ref => document.cos.resolveDict(ref)!);
}

function appearance(document: PdfDocument, field: PdfCosDict): string {
  const ap = document.cos.resolveDict(dictGet(field, "AP"))!;
  const normal = document.cos.resolve(dictGet(ap, "N"));
  if (normal?.kind !== "stream") throw new Error("Missing generated appearance");
  return new TextDecoder().decode(document.cos.decodeStream(normal));
}

async function fill(bytes: Uint8Array, data: Uint8Array, retained: boolean): Promise<PdfDocument> {
  if (!retained) {
    const document = PdfDocument.load(bytes);
    for (const [name, value] of parseFormDataBytes(data)) document.setFormField(name, value);
    return PdfDocument.load(document.save());
  }
  const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024);
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", bytes); await writeFuseFile(fs, "/data", data);
  const storage = { fs, directory: "/scratch", memoryBudget };
  const source = await PdfFileSource.open(fs, "/input", { memoryBudget });
  const form = await PdfFileSource.open(fs, "/data", { memoryBudget });
  const document = await PdfRetainedDocument.open(source, storage);
  try {
    const edited = await editRetainedDocument(document, storage, { formUpdates: parseRetainedFormData(form, storage) });
    try {
      const chunks = []; for await (const chunk of saveRetainedDocumentChunks(edited.document, storage)) chunks.push(chunk);
      return PdfDocument.load(new Uint8Array(Buffer.concat(chunks)));
    } finally { await edited.close(); }
  } finally {
    await document.close(); await source.close(); await form.close();
    expect(await readFuseFile(fs, "/input")).toEqual(bytes);
    expect(await readFuseFile(fs, "/data")).toEqual(data);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    expect(memoryBudget.liveBytes).toBe(0);
    await fs.destroy();
  }
}

for (const retained of [false, true]) for (const format of ["fdf", "xfdf"]) {
  it.each([
    ["ABCDEF", "ABCDE"], ["ABCDEFGH", "ABCDE"], ["cafééé", "caféé"], ["ABC", "ABC"], ["ABCDE", "ABCDE"],
  ])(`honors effective text MaxLen in V and AP (retained=${retained}, ${format}): %s`, async (value, limited) => {
    const bytes = input();
    const data = new TextEncoder().encode(format === "xfdf"
      ? `<xfdf><fields>${names.map(name => `<field name="${name}"><value>${value}</value></field>`).join("")}</fields></xfdf>`
      : `%FDF-1.2\n<< /Fields [${names.map(name => `<< /T (${name}) /V <feff${Array.from(value, c => c.charCodeAt(0).toString(16).padStart(4, "0")).join("")}> >>`).join(" ")}] >>`);
    const result = await fill(bytes, data, retained), fields = widgets(result);
    expect(fields).toHaveLength(6);
    for (const [i, field] of fields.entries()) {
      const expected = i === 5 ? "OLD" : i === 2 || i === 4 ? value : limited;
      const stored = dictGet(field, "V");
      expect.soft(stored?.kind === "string" ? decodePdfString(stored) : undefined).toBe(expected);
      if (i === 1 || i === 4) expect(dictGet(field, "MaxLen")).toBeUndefined();
      else expect(dictGet(field, "MaxLen")).toMatchObject({ kind: "number", value: i === 2 ? 8 : 5 });
      expect(dictGet(field, "DV")).toMatchObject({ kind: "string", bytes: cosString("DEFAULT").bytes });
      expect(dictGet(field, "Ff")).toMatchObject({ kind: "number", value: i === 3 ? 1 << 24 : 0 });
      expect(dictGet(field, "Subtype")).toMatchObject({ kind: "name", decoded: "Widget" });
      expect(result.cos.resolveArray(dictGet(field, "Rect"))!.items).toMatchObject([10, 10 + i * 45, 250, 40 + i * 45].map(value => ({ kind: "number", value })));
      if (i === 5) { expect(dictGet(field, "AP")).toBeUndefined(); continue; }
      const shown = expected.replaceAll("é", String.raw`\351`);
      const ap = appearance(result, field);
      if (i === 3) {
        expect(ap.split(" Tj").length - 1).toBe(expected.length);
        for (const character of expected) expect(ap).toContain(`(${character.replaceAll("é", String.raw`\351`)}) Tj`);
      } else expect.soft(ap).toContain(`(${shown}) Tj`);
    }
    const parent = result.cos.resolveDict(dictGet(fields[1]!, "Parent"))!;
    expect(dictGet(parent, "MaxLen")).toMatchObject({ kind: "number", value: 5 });
    expect(result.cos.resolveArray(dictGet(parent, "Kids"))!.items).toHaveLength(2);
  });
}
