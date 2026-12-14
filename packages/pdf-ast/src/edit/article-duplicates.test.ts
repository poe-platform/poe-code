import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfFileSource, PdfRetainedDocument, createRetainedPageCopy, dictGet, decodePdfString, renderPdfPageToBitmap, type PdfCosRef } from "../index.js";

const input = readFileSync(new URL("../../../../tests/fixtures/media/article-duplicates.pdf", import.meta.url));

for (const mode of ["buffered", "retained"]) for (const indices of [[0, 2, 0], [0, 1, 2, 0, 1, 2], [2, 1, 0, 2, 1, 0], [2, 0, 2], [2, 1, 0], [0, 1, 2]]) {
  it(`preserves independent article occurrences (${mode}, ${indices})`, async () => {
    const source = PdfDocument.load(input);
    let bytes: Uint8Array;
    if (mode === "buffered") {
      const target = PdfDocument.create(), pageMap = new Map();
      for (const step of target.copyPagesFromSteps(source, indices, { pageMap, preserveInfo: true })) void step;
      for (const step of target.copyPagesFromSteps(source, [], { pageMap, copyCatalog: true })) void step;
      bytes = target.save();
    } else {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
      const storage = { fs, directory: "/scratch" }, file = await PdfFileSource.open(fs, "/in.pdf");
      const document = await PdfRetainedDocument.open(file, storage);
      try {
        const copy = await createRetainedPageCopy(document, indices, storage, { preserveCatalog: true, preserveInfo: true });
        try { const chunks = []; for await (const chunk of copy.chunks()) chunks.push(chunk); bytes = Buffer.concat(chunks); }
        finally { await copy.close(); }
      } finally { await document.close(); await file.close(); }
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); await fs.destroy();
    }
    const output = PdfDocument.load(bytes), catalog = output.cos.resolveDict(output.cos.rootRef)!;
    expect(output.getMetadata()).toEqual(source.getMetadata());
    const threads = output.cos.resolveArray(dictGet(catalog, "Threads"))!.items;
    const owners = new Map<number, number>(), reached = new Set<number>();
    for (const [i, page] of output.getPages().entries()) {
      for (const ref of output.cos.resolveArray(dictGet(page.dict, "B"))!.items as PdfCosRef[]) {
        expect(owners.has(ref.objectNumber)).toBe(false); owners.set(ref.objectNumber, i);
        expect(dictGet(output.cos.resolveDict(ref)!, "P")).toMatchObject({ kind: "ref", objectNumber: page.ref.objectNumber, generationNumber: 0 });
      }
      expect(renderPdfPageToBitmap(output.cos, i, { dpi: 18 }).data).toEqual(renderPdfPageToBitmap(source.cos, indices[i]!, { dpi: 18 }).data);
      const font = output.cos.resolveDict(dictGet(output.cos.resolveDict(dictGet(page.dict, "Resources"))!, "Font"))!;
      const firstFont = output.cos.resolveDict(dictGet(output.cos.resolveDict(dictGet(output.getPage(0).dict, "Resources"))!, "Font"))!;
      expect(dictGet(font, "F1")).toMatchObject({ objectNumber: (dictGet(firstFont, "F1") as PdfCosRef).objectNumber });
    }
    const occurrences: Record<string, number[][]> = { Main: [], Middle: [] };
    for (const threadRef of threads) {
      const thread = output.cos.resolveDict(threadRef)!, info = output.cos.resolveDict(dictGet(thread, "I"))!;
      const title = dictGet(info, "Title")!; expect(title.kind).toBe("string"); if (title.kind !== "string") continue;
      const first = dictGet(thread, "F") as PdfCosRef, pages: number[] = [];
      let ref = first;
      do {
        expect(reached.has(ref.objectNumber)).toBe(false); reached.add(ref.objectNumber);
        const bead = output.cos.resolveDict(ref)!, next = dictGet(bead, "N") as PdfCosRef, previous = dictGet(bead, "V")!;
        expect(dictGet(output.cos.resolveDict(next)!, "V")).toMatchObject({ objectNumber: ref.objectNumber, generationNumber: 0 });
        expect(dictGet(output.cos.resolveDict(previous)!, "N")).toMatchObject({ objectNumber: ref.objectNumber, generationNumber: 0 });
        if (ref === first || dictGet(bead, "T")) expect(dictGet(bead, "T")).toMatchObject({ objectNumber: (threadRef as PdfCosRef).objectNumber, generationNumber: 0 });
        if (owners.has(ref.objectNumber)) pages.push(owners.get(ref.objectNumber)!);
        ref = next;
      } while (ref.objectNumber !== first.objectNumber);
      occurrences[decodePdfString(title)]!.push(pages);
    }
    expect([...owners.keys()].every(id => reached.has(id))).toBe(true);
    for (const [title, sourcePages] of [["Main", [0, 2]], ["Middle", [1]]] as const) {
      const expected: number[][] = [];
      for (let occurrence = 0; ; occurrence++) {
        const pages = sourcePages.flatMap(index => {
          const selected = indices.flatMap((value, position) => value === index ? [position] : []);
          return selected[occurrence] === undefined ? [] : [selected[occurrence]!];
        });
        if (!pages.length) break; expected.push(pages);
      }
      expect(occurrences[title]!.filter(pages => pages.length)).toEqual(expected);
    }
  });
}
