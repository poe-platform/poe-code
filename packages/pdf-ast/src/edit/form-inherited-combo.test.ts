import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { serializeCosNodeBytes } from "../cos/writer.js";
import { PdfDocument } from "../document.js";
import { cosArray, cosDict, cosName, cosNumber, cosString, decodePdfString, dictGet, dictSet } from "../ast.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfMemoryBudget } from "../memory-budget.js";
import { generateDocumentFormAppearances, parseFormDataBytes, setDocumentFormField } from "./forms.js";
import { parseRetainedFormData } from "./retained-form-data.js";
import { editRetainedDocument } from "./retained-graph.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";

for (const retained of [false, true]) for (const refresh of [false, true]) {
  it.each(["parent", "child", "override"])(`resolves combo options for fill and refresh (retained=${retained}, refresh=${refresh}, %s)`, async location => {
    const original = PdfDocument.create(), page = original.addPage([250, 80]);
    const options = cosArray([["CA", "California"], ["NY", "New York"], ["TX", "Texas"]].map(pair => cosArray(pair.map(value => cosString(value)))));
    const parent = original.cos.allocateObject(cosDict({ FT: cosName("Ch"), Ff: cosNumber(1 << 17), T: cosString("address") }));
    const field = original.cos.allocateObject(cosDict({
      T: cosString("state"), Parent: parent, Subtype: cosName("Widget"),
      V: cosString(refresh ? "NY" : "CA"), I: cosArray([cosNumber(refresh ? 1 : 0)]),
      DA: cosString("/Helvetica 12 Tf"), Rect: cosArray([10, 10, 240, 40].map(value => cosNumber(value))),
    }));
    const parentDict = original.cos.resolveDict(parent)!, fieldDict = original.cos.resolveDict(field)!;
    dictSet(parentDict, "Kids", cosArray([field]));
    dictSet(location === "parent" ? parentDict : fieldDict, "Opt", options);
    if (location === "override") dictSet(parentDict, "Opt", cosArray([cosString("Parent fallback")]));
    dictSet(page.pageDict, "Annots", cosArray([field]));
    dictSet(page.pageDict, "Contents", original.cos.allocateObject({ kind: "stream", dict: cosDict({}), rawBytes: new TextEncoder().encode("q 0.5 g 1 1 5 5 re f Q\n") }));
    dictSet(original.cos.resolveDict(original.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([parent]) }));
    const input = original.save();
    const data = new TextEncoder().encode("%FDF-1.2\n<< /Fields [<< /T (address.state) /V (NY) >>] >>");
    const before = PdfDocument.load(input);
    let filled = PdfDocument.load(input);
    if (retained) {
      const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024);
      await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", input); await writeFuseFile(fs, "/data", data);
      const storage = { fs, directory: "/scratch", memoryBudget };
      const source = await PdfFileSource.open(fs, "/input"), form = await PdfFileSource.open(fs, "/data");
      const document = await PdfRetainedDocument.open(source, storage);
      try {
        const edited = await editRetainedDocument(document, storage, refresh ? { generateAppearances: true } : { formUpdates: parseRetainedFormData(form, storage) });
        try {
          const chunks = []; for await (const chunk of saveRetainedDocumentChunks(edited.document, storage)) chunks.push(chunk);
          filled = PdfDocument.load(new Uint8Array(Buffer.concat(chunks)));
        } finally { await edited.close(); }
      } finally { await document.close(); await source.close(); await form.close(); }
      expect(await readFuseFile(fs, "/input")).toEqual(input);
      expect(await readFuseFile(fs, "/data")).toEqual(data);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      expect(memoryBudget.liveBytes).toBe(0);
      memoryBudget.close(); await fs.destroy();
    } else {
      if (refresh) generateDocumentFormAppearances(filled.cos);
      else for (const [name, update] of parseFormDataBytes(data)) setDocumentFormField(filled.cos, name, update);
      filled = PdfDocument.load(filled.save());
    }
    const dict = filled.cos.resolveDict(field)!;
    const value = dictGet(dict, "V");
    expect(value?.kind === "string" ? decodePdfString(value) : undefined).toBe("NY");
    expect(filled.cos.resolveArray(dictGet(dict, "I"))?.items.map(value => value.kind === "number" ? value.value : undefined)).toEqual([1]);
    const appearance = filled.cos.resolve(dictGet(filled.cos.resolveDict(dictGet(dict, "AP"))!, "N"));
    if (appearance?.kind !== "stream") throw new Error("Missing combo appearance");
    expect(new TextDecoder().decode(appearance.rawBytes)).toContain("(New York) Tj");
    expect(dictGet(dict, "Parent")).toMatchObject(parent);
    expect(serializeCosNodeBytes(dictGet(dict, "T")!)).toEqual(serializeCosNodeBytes(dictGet(before.cos.resolveDict(field)!, "T")!));
    if (location === "parent") expect(dictGet(dict, "Opt")).toBeUndefined();
    else expect(serializeCosNodeBytes(dictGet(dict, "Opt")!)).toEqual(serializeCosNodeBytes(options));
    expect(serializeCosNodeBytes(filled.cos.resolveDict(parent)!)).toEqual(serializeCosNodeBytes(before.cos.resolveDict(parent)!));
    const content = dictGet(before.getPage(0).pageDict, "Contents");
    expect(serializeCosNodeBytes(filled.cos.resolve(content)!)).toEqual(serializeCosNodeBytes(before.cos.resolve(content)!));
    expect(serializeCosNodeBytes(dictGet(filled.getPage(0).pageDict, "Annots")!)).toEqual(serializeCosNodeBytes(dictGet(before.getPage(0).pageDict, "Annots")!));
  });
}
