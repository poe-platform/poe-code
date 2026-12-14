import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { expect, it } from "vitest";
import { PdfDocument } from "../document.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { cosName, dictGet, dictSet } from "../ast.js";
import { createRetainedPageCopy } from "./retained-page-copy.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";

it.each([
  ["2.0", undefined, undefined, undefined, "2.0"],
  ["1.7", "2.0", undefined, undefined, "2.0"],
  ["1.4", undefined, undefined, undefined, "1.4"],
  ["1.4", undefined, "2.0", undefined, "2.0"],
  ["2.0", undefined, "1.4", undefined, "2.0"],
  ["1.7", "2.0", undefined, "1.7", "1.7"],
] as const)("retains source version %s/%s and secondary %s (explicit %s)", async (header, catalogVersion, secondary, version, expected) => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const storage = { fs, directory: "/scratch" };
  const sources: PdfFileSource[] = [], documents: PdfRetainedDocument[] = [];
  try {
    for (const [index, sourceVersion] of [header, ...(secondary ? [secondary] : [])].entries()) {
      const input = PdfDocument.create(); input.setVersion(sourceVersion); input.addPage().drawText("Copied text", { x: 10, y: 20 });
      if (index === 0 && catalogVersion) dictSet(input.cos.resolveDict(input.cos.rootRef)!, "Version", cosName(catalogVersion));
      await writeFuseFile(fs, `/input${index}`, input.save());
      const source = await PdfFileSource.open(fs, `/input${index}`); sources.push(source);
      documents.push(await PdfRetainedDocument.open(source, storage));
    }
    if (version) {
      const output = []; for await (const chunk of saveRetainedDocumentChunks(documents[0]!, storage, { version })) output.push(chunk);
      const saved = PdfDocument.load(new Uint8Array(Buffer.concat(output)));
      expect(saved.version).toBe(version);
      expect(dictGet(saved.cos.resolveDict(saved.cos.rootRef)!, "Version")).toBeUndefined();
    }
    const copy = await createRetainedPageCopy(documents.map(document => ({ document, indices: [0] })), storage, { preserveCatalog: true, ...(version ? { version } : {}) });
    try {
      const graph = await copy.openDocument(); expect(graph.crossReference.version).toBe(expected);
      for (const chunks of [copy.chunks(), saveRetainedDocumentChunks(graph, storage, { version: expected })]) {
        const output = []; for await (const chunk of chunks) output.push(chunk);
        const bytes = new Uint8Array(Buffer.concat(output));
        expect(new TextDecoder().decode(bytes.subarray(0, 8))).toBe(`%PDF-${expected}`);
        const saved = PdfDocument.load(bytes); expect(saved.getPageCount()).toBe(documents.length);
        expect(saved.getPage(0).extractText()).toContain("Copied text");
        const override = dictGet(saved.cos.resolveDict(saved.cos.rootRef)!, "Version");
        expect(override?.kind === "name" ? Number(override.decoded) : 0).toBeLessThanOrEqual(Number(expected));
      }
    } finally { await copy.close(); }
  } finally {
    for (const document of documents) await document.close();
    for (const source of sources) await source.close();
  }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
