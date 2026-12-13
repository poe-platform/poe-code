import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfFileSource, PdfRetainedDocument, cosArray, cosDict, cosName, cosNumber, cosStream, dictGet, dictSet, decodeStreamObject } from "../index.js";
import { createRetainedPageCopy } from "./retained-page-copy.js";
import { editRetainedDocument } from "./retained-graph.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";

const numbers = (values: number[]) => cosArray(values.map(value => cosNumber(value)));
const paint = new TextEncoder().encode("1 0 0 rg 0 0 40 30 re f\n");

for (const mode of ["buffered", "retained"]) for (const owner of [false, true]) for (const selective of [false, true]) {
  it(`keeps duplicated annotation geometry independent (${mode}, owner=${owner}, selective=${selective})`, async () => {
    const source = PdfDocument.create(), page = source.addPage([300, 200]);
    page.setRotation(90);
    const appearance = source.cos.allocateObject(cosStream(cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"), BBox: numbers([0, 0, 40, 30]) }), paint));
    const square = source.cos.allocateObject(cosDict({ Type: cosName("Annot"), Subtype: cosName("Square"), Rect: numbers([20, 40, 60, 70]), AP: cosDict({ N: appearance }), ...(owner ? { P: page.ref } : {}) }));
    const link = source.cos.allocateObject(cosDict({ Type: cosName("Annot"), Subtype: cosName("Link"), Rect: numbers([100, 100, 150, 120]), Dest: cosArray([page.ref, cosName("Fit")]), ...(owner ? { P: page.ref } : {}) }));
    dictSet(page.dict, "Annots", source.cos.allocateObject(cosArray([square, link])));
    const fs = createMemoryFuseFileSystem(), storage = { fs, directory: "/" };
    await writeFuseFile(fs, "/input.pdf", source.save());
    const file = await PdfFileSource.open(fs, "/input.pdf"), retained = await PdfRetainedDocument.open(file, storage);
    const copy = mode === "retained" ? await createRetainedPageCopy(retained, [0, 0], storage) : undefined;
    try {
      let duplicated: PdfRetainedDocument;
      let bufferedFile: PdfFileSource | undefined;
      if (copy) duplicated = await copy.openDocument();
      else {
        const target = PdfDocument.create(); target.copyPagesFrom(source, [0, 0]);
        await writeFuseFile(fs, "/buffered.pdf", target.save());
        bufferedFile = await PdfFileSource.open(fs, "/buffered.pdf");
        duplicated = await PdfRetainedDocument.open(bufferedFile, storage);
      }
      try {
        const edited = await editRetainedDocument(duplicated, storage, {
          flattenRotation: true,
          ...(selective ? { rotations: [{ pageIndex: 1, degrees: 0 }] } : {}),
        });
        try {
          const chunks = []; for await (const chunk of saveRetainedDocumentChunks(edited.document, storage)) chunks.push(chunk);
          const output = PdfDocument.load(new Uint8Array(Buffer.concat(chunks))), identities = new Set<number>();
          for (const [index, result] of output.getPages().entries()) {
            const rotated = !selective || index === 0;
            const annotations = output.cos.resolveArray(dictGet(result.dict, "Annots"))!;
            expect(annotations.items).toHaveLength(2);
            for (const [offset, ref] of annotations.items.entries()) {
              const annotation = output.cos.resolveDict(ref)!;
              const rect = output.cos.resolveArray(dictGet(annotation, "Rect"))!;
              expect(rect.items.map(n => n.kind === "number" && n.value)).toEqual(offset === 0
                ? rotated ? [40, 240, 70, 280] : [20, 40, 60, 70]
                : rotated ? [100, 150, 120, 200] : [100, 100, 150, 120]);
              expect(ref.kind).toBe("ref");
              if (ref.kind === "ref") { expect(identities.has(ref.objectNumber)).toBe(false); identities.add(ref.objectNumber); }
              if (owner) expect(dictGet(annotation, "P")).toMatchObject({ objectNumber: result.ref.objectNumber });
              else expect(dictGet(annotation, "P")).toBeUndefined();
              if (offset === 1) expect(output.cos.resolveArray(dictGet(annotation, "Dest"))!.items[0]).toMatchObject({ objectNumber: output.getPage(0).ref.objectNumber });
              else {
                const ap = output.cos.resolveDict(dictGet(annotation, "AP"))!;
                const stream = output.cos.resolve(dictGet(ap, "N"))!;
                expect(stream.kind).toBe("stream");
                if (stream.kind !== "stream") throw new Error("missing appearance");
                expect(decodeStreamObject(stream)).toEqual(paint);
                const matrix = output.cos.resolveArray(dictGet(stream.dict, "Matrix"));
                expect(matrix?.items.map(n => n.kind === "number" && n.value)).toEqual(rotated ? [0, -1, 1, 0, 0, 300] : undefined);
              }
            }
          }
        } finally { await edited.close(); }
      } finally { if (!copy) await duplicated.close(); await bufferedFile?.close(); }
    } finally { await copy?.close(); await retained.close(); await file.close(); }
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(mode === "buffered" ? ["buffered.pdf", "input.pdf"] : ["input.pdf"]);
    await fs.destroy();
  });
}
