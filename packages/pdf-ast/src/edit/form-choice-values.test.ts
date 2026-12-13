import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "../document.js";
import { cosArray, cosDict, cosName, cosNumber, cosString, decodePdfString, dictGet, dictSet } from "../ast.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { parseFormDataBytes, setDocumentFormField } from "./forms.js";
import { parseRetainedFormData } from "./retained-form-data.js";
import { editRetainedDocument } from "./retained-graph.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";

const options = [["CA", "California"], ["NY", "New York"], ["TX", "Texas"], ["A,B", "Comma value"], [" space ", "Spaced"], ["On", "On label"]];
for (const format of ["xfdf", "xfdf-empty", "fdf", "fdf-scalar", "shorthand"]) {
  it.each(([
    [["A,B"], ["A,B"], [3]],
    [["A,B", "CA"], ["A,B", "CA"], [0, 3]],
    [["CA", "TX"], ["CA", "TX"], [0, 2]],
    [["Comma value", "California"], ["A,B", "CA"], [0, 3]],
    [[" space ", "On"], [" space ", "On"], [4, 5]],
    [[], [], []],
  ] as [string[], string[], number[]][]).filter(([values]) => (format !== "xfdf-empty" || values.length === 0) && (format !== "fdf-scalar" || values.length === 1) && (format !== "shorthand" || !values.some(v => v.includes(",") || v.trim() !== v || v === "On"))))(`${format} preserves exact choice values %j`, async (values, exports, indices) => {
    const data = new TextEncoder().encode(format.startsWith("xfdf")
      ? `<xfdf><fields><field name="field">${values.length ? values.map(v => `<value>${v}</value>`).join("") : format === "xfdf-empty" ? "<value></value>" : "<value/>"}</field></fields></xfdf>`
      : format === "fdf-scalar" ? `%FDF-1.2\n<< /Fields [<< /T (field) /V (${values[0]}) >>] >>` : format === "fdf" ? `%FDF-1.2\n<< /Fields [<< /T (field) /V [${values.map(v => `(${v})`).join(" ")}] >>] >>` : `field=${values.join(",")}`);
    const original = PdfDocument.create(); const page = original.addPage();
    const field = cosDict({ FT: cosName("Ch"), T: cosString("field"), Ff: cosNumber(1 << 21), V: cosArray([cosString("NY")]), I: cosArray([cosNumber(1)]), Rect: cosArray([0, 0, 200, 120].map(v => cosNumber(v))), Opt: cosArray(options.map(pair => cosArray(pair.map(v => cosString(v))))) });
    const ref = original.cos.allocateObject(field);
    dictSet(page.pageDict, "Annots", cosArray([ref]));
    dictSet(original.cos.resolveDict(original.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([ref]) }));
    const bytes = original.save();
    const buffered = PdfDocument.load(bytes);
    for (const [name, value] of parseFormDataBytes(data)) setDocumentFormField(buffered.cos, name, value);
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/input", bytes); await writeFuseFile(fs, "/data", data);
    const source = await PdfFileSource.open(fs, "/input"), form = await PdfFileSource.open(fs, "/data");
    const storage = { fs, directory: "/scratch" }, retained = await PdfRetainedDocument.open(source, storage);
    try {
      const edited = await editRetainedDocument(retained, storage, { formUpdates: parseRetainedFormData(form, storage) });
      try {
        const chunks = []; for await (const chunk of saveRetainedDocumentChunks(edited.document, storage)) chunks.push(chunk);
        for (const doc of [buffered, PdfDocument.load(new Uint8Array(Buffer.concat(chunks)))]) {
          const filled = doc.cos.resolveDict(ref)!;
          const v = doc.cos.resolveArray(dictGet(filled, "V"));
          expect(v?.items.map(item => item.kind === "string" ? decodePdfString(item) : null)).toEqual(exports);
          expect(doc.cos.resolveArray(dictGet(filled, "I"))?.items.map(item => item.kind === "number" ? item.value : null)).toEqual(indices);
        }
      } finally { await edited.close(); }
    } finally { await retained.close(); await source.close(); await form.close(); }
  });
}
