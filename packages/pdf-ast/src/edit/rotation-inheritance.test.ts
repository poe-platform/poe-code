import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { cosDict, cosNumber, dictGet, dictSet } from "../ast.js";
import { serializeCosDocument } from "../cos/writer.js";
import { PdfDocument } from "../document.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { editRetainedDocument } from "./retained-graph.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";

for (const graph of [false, true]) for (const raw of ["90.5", "90.0", "depth-limit"]) {
  it(`retained ${graph ? "graph" : "save"} relative rotation: ${raw}`, async () => {
    const original = PdfDocument.create(), page = original.addPage([30, 40]);
    const parent = original.cos.resolveDict(dictGet(original.cos.resolveDict(original.cos.rootRef)!, "Pages"))!;
    dictSet(parent, "Rotate", cosNumber(raw === "90.5" ? 90 : 0));
    dictSet(page.dict, "Rotate", cosNumber(raw === "90.5" ? 90.5 : 90, raw === "depth-limit" ? "90.0" : raw));
    if (raw === "depth-limit") {
      let ancestor = original.cos.allocateObject(cosDict({ Rotate: cosNumber(270) }));
      for (let i = 0; i < 8; i++) ancestor = original.cos.allocateObject(cosDict({ Parent: ancestor, Rotate: cosNumber(90, "90.0") }));
      dictSet(page.dict, "Parent", ancestor);
    }
    const input = serializeCosDocument({ objects: [...original.cos.objects.values()], rootRef: original.cos.rootRef });
    // Viewer interpretation stays unchanged even though QPDF editing skips real tokens.
    expect(PdfDocument.load(input).getPage(0).getRotation()).toBe(raw === "90.5" ? 0 : 90);
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", input);
    const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
    const document = await PdfRetainedDocument.open(source, storage);
    const options = { rotations: [{ pageIndex: 0, degrees: 90, relative: true }], ...(raw === "depth-limit" ? { maxRecursionDepth: 4 } : {}) };
    const before = await readFuseDirectory(fs, "/scratch");
    let yielded = 0;
    async function edit() {
      const edited = graph ? await editRetainedDocument(document, storage, options) : undefined;
      try {
        const chunks = [];
        for await (const chunk of saveRetainedDocumentChunks(edited?.document ?? document, storage, edited ? {} : options)) { chunks.push(chunk); yielded += chunk.length; }
        expect(PdfDocument.load(Buffer.concat(chunks)).getPage(0).getRotation()).toBe(raw === "90.5" ? 180 : 90);
      } finally { await edited?.close(); }
    }
    try {
      // The graph recovers the shallow Kids ancestry instead of following the
      // unrelated, over-deep Parent chain. Raw saving still checks that chain.
      if (raw === "depth-limit" && !graph) { await expect(edit()).rejects.toMatchObject({ code: "E_LIMIT" }); expect(yielded).toBe(0); }
      else await edit();
      expect(await readFuseDirectory(fs, "/scratch")).toEqual(before);
    } finally { await document.close(); await source.close(); }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  });
}
