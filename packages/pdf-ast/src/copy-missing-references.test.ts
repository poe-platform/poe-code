import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { PdfDocument, cosArray, cosDict, cosRef, cosString, dictGet, dictSet } from "./index.js";
import { drainWork } from "./work.js";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfFileSource } from "./source.js";
import { PdfRetainedDocument } from "./retained-document.js";
import { copyRetainedPagesChunks } from "./edit/retained-page-copy.js";

for (const mode of ["buffered", "retained"]) for (const missing of ["both", "JavaScript", "Outlines"] as const) {
  it(`copies unresolved ${missing} catalog references as PDF null (${mode})`, async () => {
    const source = PdfDocument.create();
    source.addPage().drawText("First page", { x: 20, y: 20 });
    source.addPage().drawText("Second page", { x: 20, y: 20 });
    const catalog = source.cos.resolveDict(source.cos.rootRef)!;
    const metadata = source.cos.allocateObject(cosString("retained metadata"));
    dictSet(catalog, "Names", cosDict({
      JavaScript: missing === "Outlines" ? { kind: "null" } : cosRef(900),
      Custom: cosArray([metadata, cosRef(902), metadata]),
    }));
    dictSet(catalog, "Outlines", missing === "JavaScript" ? { kind: "null" } : cosRef(901));
    const input = source.save();
    const before = input.slice();
    const loaded = PdfDocument.load(input);
    let bytes: Uint8Array;
    if (mode === "buffered") {
      const output = PdfDocument.create();
      drainWork(output.copyPagesFromSteps(loaded, [0, 1], { preserveCatalog: true }));
      bytes = output.save();
    } else {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/scratch");
      await writeFuseFile(fs, "/input.pdf", input);
      const storage = { fs: fs, directory: "/scratch" };
      const file = await PdfFileSource.open(fs, "/input.pdf");
      const document = await PdfRetainedDocument.open(file, storage);
      try {
        const chunks = [];
        for await (const chunk of copyRetainedPagesChunks(document, [0, 1], storage, { preserveCatalog: true })) chunks.push(chunk);
        bytes = new Uint8Array(Buffer.concat(chunks));
      } finally {
        await document.close();
        await file.close();
      }
      expect(await readFuseFile(fs, "/input.pdf")).toEqual(before);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    }
    const saved = PdfDocument.load(bytes);
    const root = saved.cos.resolveDict(saved.cos.rootRef)!;
    const names = saved.cos.resolveDict(dictGet(root, "Names"))!;
    expect(dictGet(root, "Outlines")).toMatchObject({ kind: "null" });
    expect(dictGet(names, "JavaScript")).toMatchObject({ kind: "null" });
    const custom = dictGet(names, "Custom");
    expect(custom?.kind).toBe("array");
    if (custom?.kind !== "array") throw new Error("Missing custom metadata");
    expect(custom.items[1]).toMatchObject({ kind: "null" });
    expect(saved.cos.resolve(custom.items[0])).toBe(saved.cos.resolve(custom.items[2]));
    expect(saved.cos.resolve(custom.items[0])).toMatchObject({ kind: "string", bytes: cosString("retained metadata").bytes });
    expect(new TextDecoder().decode(bytes)).not.toContain(" 0 0 R");
    expect(saved.getPageCount()).toBe(2);
    expect(saved.extractText()).toBe(loaded.extractText());
    expect(input).toEqual(before);
  });
}
