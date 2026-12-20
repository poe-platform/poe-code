import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosArray, cosBool, cosDict, cosName, cosNumber, cosStream, cosString, decodePdfString, dictGet, dictSet } from "../index.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { editRetainedDocument } from "./retained-graph.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";

// Recorded QPDF 12.4.3 behavior: generate before removing only the catalog form.
for (const [generateAppearances, removeAcroform] of [[true, false], [false, true], [true, true]] as const) {
  it(`retains widget appearance with generate=${generateAppearances}, remove=${removeAcroform}`, async () => {
    const input = PdfDocument.create(), page = input.addPage([200, 180]);
    page.drawText("Page", { x: 10, y: 150, size: 10 });
    const empty = "/Tx BMC\nEMC\n", rect = cosArray([10, 100, 110, 120].map(value => cosNumber(value)));
    const appearance = input.cos.allocateObject(cosStream(Buffer.from(empty), { dict: cosDict({
      Type: cosName("XObject"), Subtype: cosName("Form"), BBox: cosArray([0, 0, 100, 20].map(value => cosNumber(value)))
    }) }));
    const widget = input.cos.allocateObject(cosDict({ Type: cosName("Annot"), Subtype: cosName("Widget"),
      FT: cosName("Tx"), T: cosString("text"), V: cosString("NEW"), F: cosNumber(4), Rect: rect, AP: cosDict({ N: appearance }) }));
    dictSet(page.dict, "Annots", cosArray([widget]));
    dictSet(input.cos.resolveDict(input.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([widget]), NeedAppearances: cosBool(true) }));
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", input.save());
    const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
    const document = await PdfRetainedDocument.open(source, storage);
    let output: PdfDocument;
    try {
      const edited = await editRetainedDocument(document, storage, { generateAppearances, removeAcroform });
      try {
        const chunks = []; for await (const chunk of saveRetainedDocumentChunks(edited.document, storage)) chunks.push(chunk);
        output = PdfDocument.load(Buffer.concat(chunks));
      } finally { await edited.close(); }
    } finally { await document.close(); await source.close(); }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    expect(!!dictGet(output.cos.resolveDict(output.cos.rootRef)!, "AcroForm")).toBe(!removeAcroform);
    const annots = output.cos.resolveArray(dictGet(output.getPage(0).dict, "Annots"))!;
    expect(annots.items).toHaveLength(1);
    const field = output.cos.resolveDict(annots.items[0])!;
    const value = dictGet(field, "V");
    expect(value?.kind === "string" && decodePdfString(value)).toBe("NEW");
    expect(output.cos.resolveArray(dictGet(field, "Rect"))!.items.map(node => node.kind === "number" && node.value)).toEqual([10, 100, 110, 120]);
    expect(output.getPage(0).getSize()).toEqual(page.getSize());
    const stream = output.cos.resolve(dictGet(output.cos.resolveDict(dictGet(field, "AP"))!, "N"));
    if (stream?.kind !== "stream") throw new Error("missing appearance");
    const paint = Buffer.from(output.cos.decodeStream(stream)).toString();
    if (generateAppearances) expect(paint).toContain("(NEW) Tj");
    else expect(paint).toBe(empty);
    expect(output.extractText()).toContain("Page");
  });
}
