import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "../document.js";
import { cosArray, cosDict, cosName, cosNumber, cosString, dictGet, dictSet } from "../ast.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { parseFormDataBytes, setDocumentFormField } from "./forms.js";
import { parseRetainedFormData } from "./retained-form-data.js";
import { editRetainedDocument } from "./retained-graph.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";

for (const retained of [false, true]) {
  it.each([
    ["Custom value 932", [], "Custom value 932"],
    ["", [], ""],
    ["G", [2], "Green"],
    ["Green", [2], "Green"],
  ] as const)(`replaces combo selection and appearance (retained=${retained}): %j`, async (value, indices, display) => {
    const original = PdfDocument.create(), page = original.addPage([250, 80]);
    const field = original.cos.allocateObject(cosDict({
      FT: cosName("Ch"), T: cosString("custom"), Subtype: cosName("Widget"),
      Ff: cosNumber((1 << 17) | (1 << 18)), DA: cosString("/Helvetica 12 Tf"),
      Rect: cosArray([10, 10, 240, 40].map(v => cosNumber(v))),
      Opt: cosArray([["R", "Red"], ["B", "Blue"], ["G", "Green"], ["Y", "Yellow"]].map(pair => cosArray(pair.map(v => cosString(v))))),
    }));
    dictSet(page.pageDict, "Annots", cosArray([field]));
    dictSet(original.cos.resolveDict(original.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([field]) }));
    setDocumentFormField(original.cos, "custom", "B");
    expect(dictGet(original.cos.resolveDict(field)!, "I")).toEqual(cosArray([cosNumber(1)]));
    const input = original.save();
    const data = new TextEncoder().encode(`%FDF-1.2\n<< /Fields [<< /T (custom) /V (${value}) >>] >>`);
    let filled = PdfDocument.load(input);
    if (retained) {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
      await writeFuseFile(fs, "/input", input); await writeFuseFile(fs, "/data", data);
      const storage = { fs, directory: "/scratch" };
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
    } else {
      for (const [name, update] of parseFormDataBytes(data)) setDocumentFormField(filled.cos, name, update);
      filled = PdfDocument.load(filled.save());
    }
    const dict = filled.cos.resolveDict(field)!;
    expect(dictGet(dict, "V")).toMatchObject({ kind: "string", bytes: cosString(value).bytes });
    expect(dictGet(dict, "I")).toMatchObject({ kind: "array", items: indices.map(value => ({ kind: "number", value })) });
    const appearance = filled.cos.resolve(dictGet(filled.cos.resolveDict(dictGet(dict, "AP"))!, "N"));
    if (appearance?.kind !== "stream") throw new Error("Missing combo appearance");
    const text = new TextDecoder().decode(appearance.rawBytes);
    expect(text).toContain(`(${display}) Tj`);
    expect(text).not.toContain("(Blue) Tj");
  });
}
