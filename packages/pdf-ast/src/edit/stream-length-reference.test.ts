import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { dictGet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { copyRetainedPagesChunks } from "./retained-page-copy.js";

const content = "BT /F1 18 Tf 20 100 Td (ORIGINAL CONTENT) Tj ET\n0 0.3 0.7 rg 20 20 100 30 re f\n";

for (const fixture of ["missing", "valid"]) for (const retained of [false, true]) {
  it(`copies a ${fixture} indirect stream length through the ${retained ? "retained" : "buffered"} path`, async () => {
    const input = new Uint8Array(readFileSync(new URL(`../fixtures/stream-length-reference/${fixture}.pdf`, import.meta.url)));
    let bytes: Uint8Array;
    if (retained) {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/scratch");
      await writeFuseFile(fs, "/input", input);
      const source = await PdfFileSource.open(fs, "/input"), storage = { fs, directory: "/scratch" };
      const document = await PdfRetainedDocument.open(source, storage);
      try {
        const chunks = [];
        for await (const chunk of copyRetainedPagesChunks(document, [0], storage)) chunks.push(chunk);
        bytes = new Uint8Array(Buffer.concat(chunks));
        expect(await readFuseFile(fs, "/input")).toEqual(input);
      } finally { await document.close(); await source.close(); }
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      await fs.destroy();
    } else {
      const document = PdfDocument.create();
      document.copyPagesFrom(PdfDocument.load(input), [0]);
      bytes = document.save();
    }
    const result = PdfDocument.load(bytes);
    expect(result.getPageCount()).toBe(1);
    const stream = result.cos.resolve(dictGet(result.getPage(0).dict, "Contents"));
    expect(stream?.kind).toBe("stream");
    if (stream?.kind !== "stream") throw new Error("Missing copied content stream");
    expect(dictGet(stream.dict, "Length")).toMatchObject({ kind: "number", value: stream.rawBytes.length });
    // The TS reader treats the final newline as the endstream delimiter during recovery.
    expect(new TextDecoder().decode(result.cos.decodeStream(stream))).toBe(fixture === "missing" ? content.slice(0, -1) : content);
    expect(new TextDecoder().decode(bytes)).not.toContain("99 0 R");
  });
}
