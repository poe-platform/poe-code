import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "../document.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictGet, dictSet } from "../ast.js";
import { serializeCosNodeBytes } from "../cos/writer.js";
import { setDocumentFormField } from "./forms.js";
import { editRetainedDocument } from "./retained-graph.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";

it.each([false, true])("preserves pushbutton state when importing its empty export (inherited=%s)", async inherited => {
  const input = PdfDocument.create(), page = input.addPage();
  const appearance = input.cos.allocateObject(cosStream(new TextEncoder().encode("q Q"), { dict: cosDict({ Subtype: cosName("Form"), BBox: cosArray([0, 0, 60, 20].map(value => cosNumber(value))) }) }));
  const field = cosDict({ T: cosString("reset"), Subtype: cosName("Widget"), Rect: cosArray([0, 0, 60, 20].map(value => cosNumber(value))),
    AP: cosDict({ N: appearance }), A: cosDict({ S: cosName("ResetForm") }) });
  const ref = input.cos.allocateObject(field);
  let root = ref;
  if (inherited) { root = input.cos.allocateObject(cosDict({ T: cosString("group"), FT: cosName("Btn"), Ff: cosNumber(65536), Kids: cosArray([ref]) })); dictSet(field, "Parent", root); }
  else { dictSet(field, "FT", cosName("Btn")); dictSet(field, "Ff", cosNumber(65536)); }
  dictSet(page.pageDict, "Annots", cosArray([ref]));
  dictSet(input.cos.resolveDict(input.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([root]) }));
  const bytes = input.save(), name = inherited ? "group.reset" : "reset";
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", bytes);
  const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input"), document = await PdfRetainedDocument.open(source, storage);
  try {
    const buffered = PdfDocument.load(bytes); setDocumentFormField(buffered.cos, name, "");
    const edited = await editRetainedDocument(document, storage, { formUpdates: [{ name, value: "" }] });
    try {
      const chunks = []; for await (const chunk of saveRetainedDocumentChunks(edited.document, storage)) chunks.push(chunk);
      for (const result of [buffered, PdfDocument.load(new Uint8Array(Buffer.concat(chunks)))]) {
        const updated = result.cos.resolveDict(ref)!;
        expect(dictGet(updated, "V")).toBeUndefined(); expect(dictGet(updated, "AS")).toBeUndefined();
        for (const key of ["AP", "A", "Rect"]) expect(serializeCosNodeBytes(dictGet(updated, key)!)).toEqual(serializeCosNodeBytes(dictGet(field, key)!));
      }
    } finally { await edited.close(); }
  } finally { await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); await fs.destroy();
});
