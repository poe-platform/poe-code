import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "../document.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { cosArray, cosBool, cosDict, cosName, cosNumber, cosStream, cosString, dictGet, dictSet } from "../ast.js";
import { generateDocumentFormAppearances } from "./forms.js";
import { editRetainedDocument } from "./retained-graph.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";

function fixture(need: boolean, value: string) {
  const doc = PdfDocument.create(), page = doc.addPage([120, 40]);
  const fields = [value, "1"].map((selected, group) => {
    const parent = cosDict({ FT: cosName("Btn"), Ff: cosNumber(32768), T: cosString(`group${group}`), V: cosName(selected) });
    const ref = doc.cos.allocateObject(parent);
    const kids = ["1", "2", "3"].map((state, i) => {
      const appearance = (content: string) => doc.cos.allocateObject(cosStream(new TextEncoder().encode(content), {
        dict: cosDict({ BBox: cosArray([0, 0, 20, 20].map(n => cosNumber(n))) }), compress: false
      }));
      return doc.cos.allocateObject(cosDict({ Subtype: cosName("Widget"), Parent: ref, AS: cosName(state),
        Rect: cosArray([i * 20 + group * 60, 10, i * 20 + group * 60 + 20, 30].map(n => cosNumber(n))),
        AP: cosDict({ N: cosDict({ [state]: appearance("0 g 5 5 10 10 re f"), Off: appearance("") }) }) }));
    });
    dictSet(parent, "Kids", cosArray(kids));
    return { ref, kids };
  });
  dictSet(page.dict, "Annots", cosArray(fields.flatMap(field => field.kids)));
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray(fields.map(field => field.ref)), NeedAppearances: cosBool(need) }));
  return doc.save();
}

for (const need of [false, true]) for (const value of ["2", "Off", "missing"]) {
  const selected = need ? [value === "1", value === "2", value === "3", true, false, false] : Array<boolean>(6).fill(true);
  it(`reader selects widgets from group values only on refresh (${need}, ${value})`, () => {
    const doc = PdfDocument.load(fixture(need, value));
    const bitmap = doc.getPage(0).renderToBitmap({ scale: 1 });
    expect(selected.map((_, i) => bitmap.data[(20 * 120 + i * 20 + 10) * 4]! < 100)).toEqual(selected);
  });
  for (const retained of [false, true]) it(`generation synchronizes child states (${need}, ${value}, retained=${retained})`, async () => {
    const input = fixture(need, value);
    let output: PdfDocument;
    if (retained) {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", input);
      const storage = { fs: fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input"), doc = await PdfRetainedDocument.open(source, storage);
      try {
        const edited = await editRetainedDocument(doc, storage, { generateAppearances: true });
        try {
          const chunks = []; for await (const chunk of saveRetainedDocumentChunks(edited.document, storage)) chunks.push(chunk);
          output = PdfDocument.load(new Uint8Array(Buffer.concat(chunks)));
        } finally { await edited.close(); }
      } finally { await doc.close(); await source.close(); }
      expect(await readFuseFile(fs, "/input")).toEqual(input);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    } else {
      output = PdfDocument.load(input); generateDocumentFormAppearances(output.cos);
    }
    const widgets = output.cos.resolveArray(dictGet(output.getPage(0).dict, "Annots"))!.items.map(ref => output.cos.resolveDict(ref)!);
    expect(widgets.map(widget => { const state = dictGet(widget, "AS"); return state?.kind === "name" ? state.decoded : undefined; })).toEqual(selected.map((on, i) => on ? String(i % 3 + 1) : "Off"));
    expect(output.getFormFields().map(field => field.stateValue)).toEqual([value, "1"]);
    const form = output.cos.resolveDict(dictGet(output.cos.resolveDict(output.cos.rootRef)!, "AcroForm"))!;
    expect(dictGet(form, "NeedAppearances")).toMatchObject({ kind: "boolean", value: false });
    const bitmap = output.getPage(0).renderToBitmap({ scale: 1 });
    expect(selected.map((_, i) => bitmap.data[(20 * 120 + i * 20 + 10) * 4]! < 100)).toEqual(selected);
  });
}
