import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it, vi } from "vitest";
import { cosArray, cosStream, dictGet, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { copyRetainedPagesChunks } from "./retained-page-copy.js";

it.each([16, 32].flatMap(count => [false, true].map(compressStreams => ({ count, compressStreams }))))
  ("copies $count retained catalog streams with compressStreams=$compressStreams without per-stream staging", async ({ count, compressStreams }) => {
  const document = PdfDocument.create();
  document.setTitle("Retained stream metadata");
  document.addPage();
  const payloads = Array.from({ length: count }, (_, index) => new Uint8Array(2048).fill(index));
  const catalog = document.cos.resolveDict(document.cos.rootRef)!;
  dictSet(catalog, "ApplicationData", cosArray(payloads.map(bytes => document.cos.allocateObject(cosStream(bytes, { compress: false })))));
  const input = document.save();
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", input);
  const directory = await readFuseDirectory(fs, "/");
  const source = await PdfFileSource.open(fs, "/input"), storage = { fs, directory: "/" };
  const retained = await PdfRetainedDocument.open(source, storage);
  const created = vi.spyOn(fs, "createAnonymous"), reads = vi.spyOn(fs, "read"), writes = vi.spyOn(fs, "write"), attributes = vi.spyOn(fs, "getattr");
  try {
    const chunks = [];
    for await (const bytes of copyRetainedPagesChunks(retained, [0], storage, { preserveCatalog: true, compressStreams })) chunks.push(bytes);
    const counts = { created: created.mock.calls.length, read: reads.mock.calls.length, write: writes.mock.calls.length, getattr: attributes.mock.calls.length };
    const output = PdfDocument.load(new Uint8Array(Buffer.concat(chunks)));
    expect(output.getPageCount()).toBe(1);
    expect(output.getMetadata().title).toBe("Retained stream metadata");
    const copied = dictGet(output.cos.resolveDict(output.cos.rootRef)!, "ApplicationData");
    expect(copied?.kind).toBe("array");
    if (copied?.kind === "array") {
      expect(copied.items).toHaveLength(count);
      for (const [index, reference] of copied.items.entries()) {
        const stream = output.cos.resolve(reference);
        expect(stream?.kind).toBe("stream");
        if (stream?.kind === "stream") {
          expect(output.cos.decodeStream(stream)).toEqual(payloads[index]);
          if (compressStreams) expect(dictGet(stream.dict, "Filter")).toMatchObject({ kind: "name", decoded: "FlateDecode" });
        }
      }
    }
    // These payloads fit the existing storage budget. More streams must not
    // introduce an anonymous inode and a write/read round trip per payload.
    expect(counts.created).toBeLessThanOrEqual(4);
    expect(counts.read).toBeLessThanOrEqual(8);
    expect(counts.write).toBeLessThanOrEqual(4);
    expect(counts.getattr).toBeLessThanOrEqual(24);
    expect(await readFuseFile(fs, "/input")).toEqual(input);
  } finally { await retained.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/")).toEqual(directory);
  await fs.destroy();
});
