import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { cosBool, cosRef, cosString, decodePdfString, dictDelete, dictGet, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { generateDocumentFormAppearances, setDocumentFormField } from "./forms.js";
import { editRetainedDocument } from "./retained-graph.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";

for (const retained of [false, true]) for (const regenerate of [false, true]) {
  it.each(["default", "local", "absent"])(`honors %s justification (retained=${retained}, regenerate=${regenerate})`, async mode => {
    const doc = PdfDocument.load(readFileSync(new URL(`../fixtures/form-default-justification/${mode === "local" ? "local" : "default"}.pdf`, import.meta.url)));
    const form = doc.cos.resolveDict(dictGet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm"))!;
    if (mode === "absent") dictDelete(form, "Q");
    const updates = [{ name: "main", value: "RIGHT VALUE" }, { name: "override", value: "LEFT CONTROL" }];
    if (regenerate) {
      dictSet(form, "NeedAppearances", cosBool(true));
      updates.forEach((update, i) => dictSet(doc.cos.resolveDict(cosRef(5 + i))!, "V", cosString(update.value)));
    }
    const input = doc.save();
    let output = doc;
    if (retained) {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", input);
      const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input"), document = await PdfRetainedDocument.open(source, storage);
      try {
        const edited = await editRetainedDocument(document, storage, regenerate ? { generateAppearances: true } : { formUpdates: updates });
        try {
          const chunks = []; for await (const chunk of saveRetainedDocumentChunks(edited.document, storage)) chunks.push(chunk);
          output = PdfDocument.load(new Uint8Array(Buffer.concat(chunks)));
        } finally { await edited.close(); }
      } finally {
        await document.close(); await source.close();
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
        expect(await readFuseFile(fs, "/input")).toEqual(input);
      }
    } else if (regenerate) generateDocumentFormAppearances(doc.cos);
    else for (const update of updates) setDocumentFormField(doc.cos, update.name, update.value);
    expect(output.getFormFields().map(field => field.justification)).toEqual([mode === "absent" ? "Left" : "Right", "Left"]);
    for (const [i, update] of updates.entries()) {
      const field = output.cos.resolveDict(cosRef(5 + i))!;
      for (const [key, expected] of [["V", update.value], ["DV", "OLD"]]) {
        const value = dictGet(field, key!);
        expect(value?.kind === "string" ? decodePdfString(value) : undefined).toBe(expected);
      }
      const q = dictGet(field, "Q");
      expect(q?.kind === "number" ? q.value : undefined).toBe(i === 1 ? 0 : mode === "local" ? 2 : undefined);
      const normal = output.cos.resolve(dictGet(output.cos.resolveDict(dictGet(field, "AP"))!, "N"));
      expect(normal?.kind).toBe("stream"); if (normal?.kind !== "stream") throw new Error("missing appearance");
      const content = new TextDecoder().decode(normal.rawBytes), tokens = content.split(" ");
      expect(content).toContain(`(${update.value}) Tj`);
      expect(Number(tokens[tokens.indexOf("Td") - 2])).toBe(i === 0 && mode !== "absent" ? 117.98 : 2);
    }
    const pageContent = output.cos.resolve(cosRef(9)), originalContent = doc.cos.resolve(cosRef(9));
    expect(pageContent?.kind === "stream" && [...pageContent.rawBytes]).toEqual(originalContent?.kind === "stream" && [...originalContent.rawBytes]);
  });
}
