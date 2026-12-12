import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { expect, it } from "vitest";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictGet, dictSet } from "../ast.js";
import { flattenDocumentFormFields, setDocumentFormField } from "./forms.js";
import { editRetainedDocument } from "./retained-graph.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";

for (const retained of [false, true]) {
  for (const radio of [false, true]) {
    it.each(["0", "false", "true", "Yes", "Custom", "", "Off", true, false])(
      `preserves literal button states (retained=${retained}, radio=${radio}): %j`, async value => {
        const doc = PdfDocument.create(), page = doc.addPage([100, 60]);
        doc.addPage([100, 60]).drawRect({ x: 0, y: 0, width: 100, height: 60, fill: { r: 0, g: 0, b: 1 } });
        const on = typeof value === "string" && value !== "Off" ? value : "false";
        const appearances = ["0 1 0", "1 0 0"].map(color => doc.cos.allocateObject(cosStream(
          new TextEncoder().encode(`${color} rg 0 0 20 20 re f`),
          { dict: cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"), BBox: cosArray([0, 0, 20, 20].map(v => cosNumber(v))) }) },
        )));
        const widgets = (radio ? ["Other", on] : [on]).map((state, i) => cosDict({
          Subtype: cosName("Widget"), AS: cosName(state),
          Rect: cosArray([10 + 30 * i, 20, 30 + 30 * i, 40].map(v => cosNumber(v))),
          AP: cosDict({ N: cosDict({ Off: appearances[0]!, [state]: appearances[1]! }) }),
        }));
        const refs = widgets.map(widget => doc.cos.allocateObject(widget));
        const field = radio ? cosDict({ Kids: cosArray(refs), Ff: cosNumber(32768) }) : widgets[0]!;
        dictSet(field, "FT", cosName("Btn")); dictSet(field, "T", cosString("field")); dictSet(field, "V", cosName(on));
        const fieldRef = radio ? doc.cos.allocateObject(field) : refs[0]!;
        if (radio) for (const widget of widgets) dictSet(widget, "Parent", fieldRef);
        dictSet(page.pageDict, "Annots", cosArray(refs));
        dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([fieldRef]) }));
        const input = doc.save(), control = doc.getPage(1).renderToBitmap({ scale: 1 }).data;
        const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
        async function edit(bytes: Uint8Array, update?: string | boolean, flatten = false) {
          if (!retained) {
            const result = PdfDocument.load(bytes);
            if (update !== undefined) setDocumentFormField(result.cos, "field", update);
            if (flatten) flattenDocumentFormFields(result.cos);
            return PdfDocument.load(result.save());
          }
          await writeFuseFile(fs, "/input", bytes);
          const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
          const document = await PdfRetainedDocument.open(source, storage);
          try {
            const edited = await editRetainedDocument(document, storage, {
              formUpdates: update === undefined ? [] : [{ name: "field", value: update }], flattenForms: flatten,
            });
            try {
              const chunks = []; for await (const chunk of saveRetainedDocumentChunks(edited.document, storage)) chunks.push(chunk);
              return PdfDocument.load(new Uint8Array(Buffer.concat(chunks)));
            } finally { await edited.close(); }
          } finally { await document.close(); await source.close(); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); }
        }
        const selected = value === false || value === "Off" ? "Off" : value === true ? radio ? "Other" : on : value;
        const states = (radio ? ["Other", on] : [on]).map(state => state === selected ? selected : "Off");
        const filled = await edit(input, value);
        const catalog = filled.cos.resolveDict(filled.cos.rootRef)!;
        const form = filled.cos.resolveDict(dictGet(catalog, "AcroForm"))!;
        const fields = filled.cos.resolveArray(dictGet(form, "Fields"))!;
        expect(dictGet(filled.cos.resolveDict(fields.items[0])!, "V")).toMatchObject({ kind: "name", decoded: selected });
        const annotations = filled.cos.resolveArray(dictGet(filled.getPage(0).pageDict, "Annots"))!;
        expect(annotations.items.map(ref => dictGet(filled.cos.resolveDict(ref)!, "AS"))).toMatchObject(states.map(state => ({ kind: "name", decoded: state })));
        const together = await edit(input, value, true), separate = await edit(filled.save(), undefined, true);
        for (const [stage, result] of [together, separate].entries()) {
          const bitmap = result.getPage(0).renderToBitmap({ scale: 1 });
          for (const [i, state] of states.entries()) {
            const offset = (30 * bitmap.width + 20 + 30 * i) * 4;
            expect([...bitmap.data.slice(offset, offset + 3)], `stage ${stage}, widget ${i}, size ${bitmap.width}x${bitmap.height}`).toEqual(state === "Off" ? [0, 255, 0] : [255, 0, 0]);
          }
          expect(result.getPage(1).renderToBitmap({ scale: 1 }).data).toEqual(control);
        }
        expect(together.getFormFields()).toEqual([]); expect(separate.getFormFields()).toEqual([]);
      },
    );
  }
}
