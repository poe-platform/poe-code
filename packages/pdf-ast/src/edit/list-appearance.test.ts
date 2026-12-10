import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "../document.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { cosArray, cosDict, cosName, cosNumber, cosString, dictGet, dictSet } from "../ast.js";
import { setDocumentFormField } from "./forms.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";
import { editRetainedDocument } from "./retained-graph.js";

for (const retained of [false, true]) for (const value of ["e", "b,d", ""]) {
  it(`fills list widget with visible selected labels (${retained ? "retained" : "buffered"}, ${value})`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage([200, 200]);
    const field = cosDict({ FT: cosName("Ch"), T: cosString("list"), Ff: cosNumber(1 << 21),
      V: cosString("a"), I: cosArray([cosNumber(0)]), TI: cosNumber(0), DA: cosString("/Cour 10 Tf"),
      Opt: cosArray(["a", "b", "c", "d", "e"].map(v => cosArray([cosString(v), cosString(`Label ${v}`)]))) });
    const ref = doc.cos.allocateObject(field);
    const widget = doc.cos.allocateObject(cosDict({ Type: cosName("Annot"), Subtype: cosName("Widget"), Parent: ref,
      Rect: cosArray([10, 20, 190, 72].map(v => cosNumber(v))) }));
    dictSet(field, "Kids", cosArray([widget])); dictSet(page.dict, "Annots", cosArray([widget]));
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([ref]) }));
    let output = doc;
    if (!retained) setDocumentFormField(doc.cos, "list", value);
    else {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", doc.save());
      const storage = { fs: fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
      const document = await PdfRetainedDocument.open(source, storage);
      try {
        const edited = await editRetainedDocument(document, storage, { formUpdates: [{ name: "list", value }] });
        try {
          const chunks = []; for await (const chunk of saveRetainedDocumentChunks(edited.document, storage)) chunks.push(chunk);
          output = PdfDocument.load(Buffer.concat(chunks));
        } finally { await edited.close(); }
      } finally { await document.close(); await source.close(); }
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    }
    const target = output.cos.resolveDict(output.cos.resolveArray(dictGet(output.getPage(0).dict, "Annots"))!.items[0])!;
    const ap = output.cos.resolveDict(dictGet(target, "AP"))!, stream = output.cos.resolve(dictGet(ap, "N"))!;
    if (stream.kind !== "stream") throw new Error("missing appearance");
    const content = Buffer.from(output.cos.decodeStream(stream)).toString().replace(/<([0-9a-f]+)>/g, (_, hex: string) => `(${Buffer.from(hex, "hex").toString("latin1")})`);
    const highlights = content.split("0.75 g").length - 1;
    expect(highlights).toBe(value === "" ? 0 : value === "b,d" ? 2 : 1);
    for (const selected of value.split(",").filter(Boolean)) expect(content).toContain(`(Label ${selected}) Tj`);
    expect(content).toContain(value === "e" ? "(Label d) Tj" : "(Label a) Tj");
  });
}
