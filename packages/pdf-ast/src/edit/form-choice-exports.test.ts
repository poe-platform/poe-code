import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "../document.js";
import { cosArray, cosDict, cosName, cosNumber, cosString, decodePdfString, dictGet, dictSet } from "../ast.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfMemoryBudget } from "../memory-budget.js";
import { parseFormDataBytes, setDocumentFormField } from "./forms.js";
import { parseRetainedFormData } from "./retained-form-data.js";
import { editRetainedDocument } from "./retained-graph.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";

for (const retained of [false, true]) for (const format of ["fdf", "xfdf"]) {
  for (const order of ["before", "after", "unique"]) for (const flags of [0, 1 << 17, (1 << 17) | (1 << 18), 1 << 21]) {
    const multi = flags === 1 << 21;
    it.each((multi ? [["B"], ["B", "C"], ["C"], ["Bee"], []] : [["B"], ["C"], ["Bee"]]).map(values => ({ values })))(
      `prefers exports over labels (retained=${retained}, ${format}, ${order}, flags=${flags}): $values`, async ({ values }) => {
        const options = order === "after" ? [["B", "Bee"], ["A", "B"], ["C", "See"]]
          : [["A", order === "unique" ? "Alpha" : "B"], ["B", "Bee"], ["C", "See"]];
        const exports = values.map(value => value === "Bee" ? "B" : value);
        const indices = options.flatMap(([value], index) => exports.includes(value!) ? [index] : []);
        const original = PdfDocument.create(), page = original.addPage([250, 150]);
        const ref = original.cos.allocateObject(cosDict({
          FT: cosName("Ch"), T: cosString("field"), Subtype: cosName("Widget"), Ff: cosNumber(flags),
          V: multi ? cosArray([cosString("C")]) : cosString("C"), I: cosArray([cosNumber(2)]),
          DA: cosString("/Helvetica 12 Tf"), Rect: cosArray([10, 10, 240, 140].map(v => cosNumber(v))),
          Opt: cosArray(options.map(pair => cosArray(pair.map(v => cosString(v))))),
        }));
        dictSet(page.pageDict, "Annots", cosArray([ref]));
        dictSet(original.cos.resolveDict(original.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([ref]) }));
        const input = original.save();
        const data = new TextEncoder().encode(format === "xfdf"
          ? `<xfdf><fields><field name="field">${values.length ? values.map(v => `<value>${v}</value>`).join("") : "<value/>"}</field></fields></xfdf>`
          : `%FDF-1.2\n<< /Fields [<< /T (field) /V ${values.length === 1 ? `(${values[0]})` : `[${values.map(v => `(${v})`).join(" ")}]`} >>] >>`);
        let filled = PdfDocument.load(input);
        if (retained) {
          const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024);
          await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", input); await writeFuseFile(fs, "/data", data);
          const storage = { fs, directory: "/scratch", memoryBudget };
          const source = await PdfFileSource.open(fs, "/input"), form = await PdfFileSource.open(fs, "/data");
          const document = await PdfRetainedDocument.open(source, storage);
          try {
            const edited = await editRetainedDocument(document, storage, { formUpdates: parseRetainedFormData(form, storage) });
            try {
              const chunks = []; for await (const chunk of saveRetainedDocumentChunks(edited.document, storage)) chunks.push(chunk);
              filled = PdfDocument.load(new Uint8Array(Buffer.concat(chunks)));
            } finally { await edited.close(); }
          } finally { await document.close(); await source.close(); await form.close(); }
          expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
          expect(memoryBudget.liveBytes).toBe(0);
          memoryBudget.close(); await fs.destroy();
        } else {
          for (const [name, value] of parseFormDataBytes(data)) setDocumentFormField(filled.cos, name, value);
          filled = PdfDocument.load(filled.save());
        }
        const field = filled.cos.resolveDict(ref)!;
        const value = dictGet(field, "V");
        expect(value?.kind === "array" ? value.items.map(v => v.kind === "string" ? decodePdfString(v) : null)
          : value?.kind === "string" ? decodePdfString(value) : null).toEqual(multi ? exports : values[0]);
        expect(filled.cos.resolveArray(dictGet(field, "I"))?.items.map(v => v.kind === "number" ? v.value : null)).toEqual(indices);
        const appearance = filled.cos.resolve(dictGet(filled.cos.resolveDict(dictGet(field, "AP"))!, "N"));
        if (appearance?.kind !== "stream") throw new Error("Missing choice appearance");
        const text = new TextDecoder().decode(appearance.rawBytes);
        if (flags & (1 << 17)) {
          expect(text).toContain(`(${exports[0] === "B" ? "Bee" : "See"}) Tj`);
        } else {
          // Every selected list row gets one highlight rectangle, never the colliding label's row.
          expect(text.split(" re f").length - 1).toBe(indices.length);
        }
      },
    );
  }
}
