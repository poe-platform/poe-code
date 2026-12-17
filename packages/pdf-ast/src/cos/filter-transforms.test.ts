import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "../document.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { copyRetainedPagesChunks } from "../edit/retained-page-copy.js";
import { saveRetainedDocumentChunks } from "../edit/retained-save.js";
import { cosArray, cosDict, cosName, cosStream, dictGet, dictSet } from "../ast.js";
import { encodeAsciiHex } from "./filters.js";
import { encodeJpeg } from "../render/raster.js";

it.each(["ASCIIHexDecode", "ASCIIHex+Flate", "DCTDecode"].flatMap(filter => [false, true].map(copy => ({ filter, copy }))))("retained writer transforms $filter (copy=$copy) at its requested decode level", async ({ filter, copy }) => {
  const plain = Uint8Array.of(255, 255);
  const bytes = filter === "DCTDecode" ? encodeJpeg({ width: 2, height: 1, data: new Uint8Array(8).fill(255) }, 100, "gray") : encodeAsciiHex(filter === "ASCIIHex+Flate" ? cosStream(plain, { compress: true }).rawBytes : plain);
  const doc = PdfDocument.create();
  dictSet(doc.addPage().pageDict, "Contents", doc.cos.allocateObject(cosStream(bytes, { dict: cosDict({ Filter: filter === "ASCIIHex+Flate" ? cosArray([cosName("ASCIIHexDecode"), cosName("FlateDecode")]) : cosName(filter) }) })));
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", doc.save());
  const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
  const retained = await PdfRetainedDocument.open(source, storage);
  try {
    for (const compressStreams of [false, true]) {
      const chunks = [];
      const outputChunks = copy ? copyRetainedPagesChunks(retained, [0], storage, { compressStreams, uncompressStreams: !compressStreams, decodeLevel: "all" })
        : saveRetainedDocumentChunks(retained, storage, { compressStreams, ...(compressStreams ? {} : { streamMode: "uncompress" as const }), decodeLevel: "all" });
      for await (const chunk of outputChunks) chunks.push(chunk);
      const output = PdfDocument.load(new Uint8Array(Buffer.concat(chunks)));
      const result = output.cos.resolve(dictGet(output.getPages()[0]!.pageDict, "Contents"));
      expect(result?.kind).toBe("stream"); if (result?.kind !== "stream") throw Error("Missing stream");
      const outputFilter = dictGet(result.dict, "Filter");
      expect(outputFilter?.kind === "name" ? outputFilter.decoded : undefined).toBe(compressStreams ? "FlateDecode" : undefined);
      expect(output.cos.decodeStream(result)).toEqual(plain);
    }
  } finally { await retained.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); await fs.destroy();
});

it.each(["complete", "return", "cancel", "memory", "output"])("JPEG stream decoding releases storage and memory on %s", async mode => {
  const { decodePdfStreamChunks } = await import("./filter-stream.js");
  const { PdfMemoryBudget } = await import("../memory-budget.js");
  const bytes = encodeJpeg({ width: 32, height: 32, data: new Uint8Array(32 * 32 * 4).fill(255) }, 100, "gray");
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const memoryBudget = new PdfMemoryBudget(mode === "memory" ? 256 : 8 * 1024 * 1024), controller = new AbortController();
  const chunks = decodePdfStreamChunks(cosDict({ Filter: cosName("DCTDecode") }), (async function* () { yield bytes; })(), {
    jpegStorage: { fs, directory: "/scratch", memoryBudget }, memoryBudget, signal: controller.signal, maxDecodedBytes: mode === "output" ? 2048 : 16384
  });
  try {
    if (mode === "memory" || mode === "output") await expect(chunks.next()).rejects.toMatchObject({ code: "E_LIMIT" });
    else {
      expect((await chunks.next()).value).toEqual(new Uint8Array(32).fill(255));
      if (mode === "cancel") {
        const failure = new Error("cancel JPEG"); controller.abort(failure); await expect(chunks.next()).rejects.toBe(failure);
      } else if (mode === "complete") {
        let rows = 1; for await (const row of chunks) { expect(row).toEqual(new Uint8Array(32).fill(255)); rows++; } expect(rows).toBe(32);
      }
    }
  } finally { await chunks.return(undefined); }
  expect(memoryBudget.liveBytes).toBe(0); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); await fs.destroy();
});

it("buffered DCT decoding retains samples and honors the decoded byte limit", async () => {
  const { decodeStreamObject } = await import("./filters.js");
  const bytes = encodeJpeg({ width: 2, height: 1, data: new Uint8Array(8).fill(255) }, 100, "rgb");
  const stream = cosStream(bytes, { dict: cosDict({ Filter: cosName("DCTDecode") }) });
  expect(decodeStreamObject(stream, 8, undefined, false, undefined, true)).toEqual(new Uint8Array(6).fill(255));
  expect(() => decodeStreamObject(stream, 4, undefined, false, undefined, true)).toThrow("budget");
  expect(decodeStreamObject(stream)).toEqual(bytes);
});

it("page copies preserve malformed generalized streams when compression cannot decode them", async () => {
  const doc = PdfDocument.create(), bytes = cosStream(Uint8Array.of(113, 10, 81, 10), { compress: true }).rawBytes;
  dictSet(doc.addPage().pageDict, "Contents", doc.cos.allocateObject(cosStream(bytes, { dict: cosDict({ Filter: cosName("LZWDecode") }) })));
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", doc.save());
  const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input"), retained = await PdfRetainedDocument.open(source, storage);
  try {
    const chunks = [];
    for await (const chunk of copyRetainedPagesChunks(retained, [0], storage, { compressStreams: true, decodeLevel: "generalized" })) chunks.push(chunk);
    const output = PdfDocument.load(new Uint8Array(Buffer.concat(chunks)));
    const stream = output.cos.resolve(dictGet(output.getPages()[0]!.pageDict, "Contents"));
    expect(stream?.kind).toBe("stream"); if (stream?.kind !== "stream") throw Error("Missing stream");
    expect(dictGet(stream.dict, "Filter")).toMatchObject({ kind: "name", decoded: "LZWDecode" }); expect(stream.rawBytes).toEqual(bytes);
  } finally { await retained.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); await fs.destroy();
});

it("JPEG encoded input is independent of the decoded output byte limit", async () => {
  const { decodePdfStreamChunks } = await import("./filter-stream.js");
  const bytes = encodeJpeg({ width: 2, height: 1, data: new Uint8Array(8).fill(255) }, 100, "gray");
  expect(bytes.length).toBeGreaterThan(8);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const rows = [];
  for await (const row of decodePdfStreamChunks(cosDict({ Filter: cosName("DCTDecode") }), (async function* () { yield bytes; })(), { jpegStorage: { fs, directory: "/scratch" }, maxDecodedBytes: 8 })) rows.push(...row);
  expect(rows).toEqual([255, 255]); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); await fs.destroy();
});
