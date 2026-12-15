import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfFileSource, PdfRetainedDocument, cosArray, cosDict, cosName, cosNumber, cosString, dictGet, dictSet, editRetainedDocument, saveRetainedDocumentChunks } from "../index.js";

for (const retained of [false, true]) {
  it.each(["text", "kids", "list"])(`replaces the form font without changing shared page fonts (%s, retained=${retained})`, async mode => {
    const doc = PdfDocument.create(), page = doc.addPage([240, 150]);
    const font = doc.cos.allocateObject(cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica"),
      Encoding: cosName("WinAnsiEncoding"), FirstChar: cosNumber(105), LastChar: cosNumber(105), Widths: cosArray([cosNumber(200)]) }));
    const resources = cosDict({ Font: cosDict({ Shared: font }) });
    dictSet(page.pageDict, "Resources", resources);
    const widget = cosDict({ Subtype: cosName("Widget"), Rect: cosArray([20, 30, 202, 64].map(v => cosNumber(v))) });
    const field = cosDict({ T: cosString("name"), FT: cosName(mode === "list" ? "Ch" : "Tx"), Q: cosNumber(2),
      ...(mode === "list" ? { Opt: cosArray([cosString("iiiii")]) } : {}) });
    const ref = doc.cos.allocateObject(field);
    const target = mode === "kids" ? doc.cos.allocateObject(widget) : ref;
    if (mode === "kids") { dictSet(field, "Kids", cosArray([target])); dictSet(widget, "Parent", ref); }
    else for (const entry of widget.entries) dictSet(field, entry.key.decoded, entry.value);
    dictSet(page.pageDict, "Annots", cosArray([target]));
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([ref]), DA: cosString("/Shared 12 Tf 0 g"), DR: resources }));
    let output = doc;
    if (retained) {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", doc.save());
      const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input"), document = await PdfRetainedDocument.open(source, storage);
      try {
        const edited = await editRetainedDocument(document, storage, { formUpdates: [{ name: "name", value: "iiiii" }], replacementFont: "/Courier" });
        try {
          const chunks = []; for await (const chunk of saveRetainedDocumentChunks(edited.document, storage)) chunks.push(chunk);
          output = PdfDocument.load(new Uint8Array(Buffer.concat(chunks)));
        } finally { await edited.close(); }
      } finally { await document.close(); await source.close(); }
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    } else doc.setFormField("name", "iiiii", "/Courier");
    const cos = output.cos, actual = cos.resolveDict(target)!;
    const normal = cos.resolve(dictGet(cos.resolveDict(dictGet(actual, "AP"))!, "N"));
    if (normal?.kind !== "stream") throw new Error("Missing appearance");
    const content = new TextDecoder().decode(cos.decodeStream(normal));
    expect(content).toContain(mode === "list" ? "<6969696969> Tj" : "144 13.226 Td (iiiii) Tj");
    const fonts = cos.resolveDict(dictGet(cos.resolveDict(dictGet(normal.dict, "Resources"))!, "Font"))!;
    expect(dictGet(cos.resolveDict(dictGet(fonts, "F1"))!, "BaseFont")).toMatchObject({ kind: "name", decoded: "Courier" });
    expect(dictGet(cos.resolveDict(font)!, "Widths")).toMatchObject({ kind: "array", items: [{ kind: "number", value: 200 }] });
    expect(dictGet(cos.resolveDict(font)!, "BaseFont")).toMatchObject({ kind: "name", decoded: "Helvetica" });
  });
}
