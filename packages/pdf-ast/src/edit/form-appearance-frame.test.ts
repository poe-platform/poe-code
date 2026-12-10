import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "../document.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { cosArray, cosBool, cosDict, cosName, cosNumber, cosStream, cosString, decodePdfString, dictGet, dictSet } from "../ast.js";
import { generateDocumentFormAppearances } from "./forms.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";
import { editRetainedDocument } from "./retained-graph.js";

for (const retained of [false, true]) for (const mode of ["existing", "identity", "explicit-zero", "explicit-90", "invalid-box", "singular-matrix", "missing"]) {
  it(`regenerates the ${mode} appearance frame (${retained ? "retained" : "buffered"})`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage([200, 200]);
    const bbox = [5, -2.826, 145.4, 11.322], matrix = [0, 1, -1, 0, 0, 0];
    const appearance = doc.cos.allocateObject(cosStream(new TextEncoder().encode("old appearance"), { dict: cosDict({
      BBox: doc.cos.allocateObject(cosArray((mode === "invalid-box" ? [0, 0, 0, 20] : bbox).map(v => cosNumber(v)))),
      ...(mode === "identity" ? {} : { Matrix: cosArray((mode === "singular-matrix" ? [0, 0, 0, 0, 0, 0] : matrix).map(v => doc.cos.allocateObject(cosNumber(v)))) }),
    }), compress: false }));
    const widget = doc.cos.allocateObject(cosDict({ FT: cosName("Tx"), T: cosString("rotated"), V: cosString("Rot-ccw field"),
      Subtype: cosName("Widget"), Rect: cosArray([20, 20, 34.148, 159.6].map(v => cosNumber(v))), DA: cosString("/Helv 0 Tf"),
      ...(mode === "missing" ? {} : { AP: doc.cos.allocateObject(cosDict({ N: appearance })) }),
      ...(mode.startsWith("explicit") ? { MK: cosDict({ R: cosNumber(mode === "explicit-zero" ? 0 : 90) }) } : {}),
    }));
    dictSet(page.dict, "Annots", cosArray([widget]));
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([widget]), NeedAppearances: cosBool(true) }));
    let output = doc;
    if (!retained) generateDocumentFormAppearances(doc.cos);
    else {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", doc.save());
      const storage = { fs: fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
      const document = await PdfRetainedDocument.open(source, storage);
      try {
        const edited = await editRetainedDocument(document, storage, { generateAppearances: true });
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
    const values = (key: string) => output.cos.resolveArray(dictGet(stream.dict, key))!.items.map(node => {
      const value = output.cos.resolve(node); if (value?.kind !== "number") throw new Error("missing number"); return value.value;
    });
    const preserved = mode === "existing" || mode === "identity";
    const expectedBox = preserved ? bbox : mode === "explicit-90" ? [0, 0, 139.6, 14.148] : [0, 0, 14.148, 139.6];
    values("BBox").forEach((value, i) => expect(value).toBeCloseTo(expectedBox[i]!, 6));
    const expectedMatrix = mode === "existing" ? matrix : mode === "explicit-90" ? [0, 1, -1, 0, 14.148, 0] : [1, 0, 0, 1, 0, 0];
    values("Matrix").forEach((value, i) => expect(value).toBeCloseTo(expectedMatrix[i]!, 6));
    const content = new TextDecoder().decode(output.cos.decodeStream(stream));
    expect(content).toContain("(Rot-ccw field) Tj");
    if (preserved) expect(content).toContain("1 0 0 1 5 -2.826 cm");
    const value = dictGet(target, "V");
    expect(value?.kind === "string" ? decodePdfString(value) : undefined).toBe("Rot-ccw field");
  });
}
