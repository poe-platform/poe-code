import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import {readFuseDirectory} from '@poe-code/safe-fs/runtime-core';
import {rangeFileSystem} from '../../testing/fuse.js';
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createByteCodec } from "@poe-code/compression";
import { PdfDocument } from "../document.js";
import { PdfFileSource } from "../source.js";
import { dictGet } from "../ast.js";
import { parseCosDocument } from "./parser.js";
import { openPdfCrossReference } from "./cross-reference.js";
import { PdfMemoryBudget } from "../memory-budget.js";
import cycleFixtures from "../fixtures/xref-cycles.json" with { type: "json" };

const text = (value: string) => new TextEncoder().encode(value);
const indexOptions = { runEntries: 2, chunkBytes: 64, cacheBytes: 128 };
async function fixture(bytes: Uint8Array, chunkBytes = 7) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  const readFile = vi.fn(async () => { throw new Error("whole read forbidden"); });
  const scratch = new Uint8Array(chunkBytes);
  const input = rangeFileSystem(()=>(bytes.length),async (offset: number, length: number) => {
        const slice = bytes.subarray(offset, offset + length);
        scratch.set(slice); return scratch.subarray(0, slice.length);
      },async () => {});
  const source = await PdfFileSource.open(input, "/input.pdf", { chunkBytes, cacheBytes: chunkBytes * 2 });
  return { source, storage: { fs: fs, directory: "/scratch" }, readFile };
}
function revisions() {
  const head = "%PDF-1.7\n";
  const old = head.length;
  const first = head + "xref\n0 3\n0 65535 f\n11 0 n\n22 0 n\ntrailer << /Size 3 /Root 1 0 R /Info 2 0 R /ID [(a)(b)] >>\n";
  const latest = first.length;
  return text(first + `xref\n1 1\n100 1 n\n1 2\n101 2 n\n0 1 f\ntrailer << /Size 3 /Prev ${old} >>\nstartxref\n${latest}\n%%EOF\n`);
}

describe("retained document cross-reference index", () => {
  it.each([1, 7, 64])("discovers real document indexes with %i-byte windows", async chunkBytes => {
    const doc = PdfDocument.create(); doc.addPage().drawText("bounded index", { x: 10, y: 20 });
    const bytes = doc.save();
    const expected = PdfDocument.load(bytes).cos;
    const { source, storage, readFile } = await fixture(bytes, chunkBytes);
    const result = await openPdfCrossReference(source, storage, { index: indexOptions });
    expect(result.version).toBe(expected.version);
    expect(result.rootRef).toEqual(expected.rootRef);
    expect(result.revisionCount).toBe(1);
    for (const [key, entry] of expected.revisions[0]!.entries) expect(await result.index.get(key)).toEqual(entry);
    expect(readFile).not.toHaveBeenCalled();
    await result.index.close();
    expect(await readFuseDirectory(storage.fs,"/scratch")).toEqual([]);
    expect((await source.read(0, 1))[0]).toBe(37);
    await source.close();
  });

  it("combines revisions newest first, resolves duplicate rows last and inherits security metadata", async () => {
    const { source, storage } = await fixture(revisions());
    const result = await openPdfCrossReference(source, storage, { index: indexOptions });
    expect(result.revisionCount).toBe(2);
    expect(await result.index.get(1)).toMatchObject({ offset: 101, generationNumber: 2 });
    expect(await result.index.get(2)).toMatchObject({ type: "free", generationNumber: 1 });
    expect(result.rootRef).toMatchObject({ objectNumber: 1 });
    expect(result.infoRef).toMatchObject({ objectNumber: 2 });
    expect(result.idArray?.items).toHaveLength(2);
    expect(dictGet(result.trailer, "Prev")).toBeDefined();
    await result.index.close();
    expect(await readFuseDirectory(storage.fs,"/scratch")).toEqual([]);
    await source.close();
  });

  it("rejects cyclic Prev links and releases caller-backed visited offsets", async () => {
    const head = "%PDF-1.7\n";
    const first = head + `xref\n1 1\n11 0 n\ntrailer << /Root 1 0 R /Prev ${head.length} >>\nstartxref\n${head.length}\n%%EOF`;
    const { source, storage } = await fixture(text(first));
    await expect(openPdfCrossReference(source, storage, { index: indexOptions, maxRevisions: 1 })).rejects.toMatchObject({ code: "E_PARSE", message: "loop detected following xref tables" });
    expect(await readFuseDirectory(storage.fs,"/scratch")).toEqual([]);
    await source.close();
  });

  it("cleans all indexes when revision admission or parsing fails", async () => {
    for (const bytes of [revisions(), text("%PDF-1.7\nxref\n1 1\n9 0 n\ntrailer << /Prev 1 >>\nstartxref\n9\n%%EOF")]) {
      const { source, storage } = await fixture(bytes);
      await expect(openPdfCrossReference(source, storage, { index: indexOptions, maxRevisions: 1 })).rejects.toBeDefined();
      expect(await readFuseDirectory(storage.fs,"/scratch")).toEqual([]);
      await source.close();
    }
  });
  it("opens generated compressed revisions with a bounded streaming decoder", async () => {
    const doc = PdfDocument.create(); doc.addPage();
    const bytes = doc.save({ objectStreams: "generate" });
    const expected = PdfDocument.load(bytes).cos;
    const { source, storage } = await fixture(bytes);
    const result = await openPdfCrossReference(source, storage, {
      index: indexOptions,
      async *decodeStream(object, chunks) {
        expect(dictGet(object.value as import("../ast.js").PdfCosDict, "Filter")).toMatchObject({ decoded: "FlateDecode" });
        const codec = createByteCodec({ direction: "decode", format: "zlib", chunkSize: 7 });
        try {
          for await (const chunk of chunks) yield* codec.push(chunk);
          if (!codec.complete) yield* codec.push(new Uint8Array(0), true);
        } finally { codec.close(); }
      },
    });
    for (const [key, entry] of expected.revisions[0]!.entries) expect(await result.index.get(key)).toEqual(entry);
    await result.index.close();
    expect(await readFuseDirectory(storage.fs,"/scratch")).toEqual([]);
    await source.close();
  });

  it("lets hybrid xref streams supersede classic free rows", async () => {
    const header = "%PDF-1.7\n";
    const binary = "3 0 obj << /Type /XRef /Size 4 /W [1 1 1] /Index [1 1] /Length 3 >> stream\n" + String.fromCharCode(2, 7, 3) + "\nendstream endobj\n";
    const table = header.length + binary.length;
    const bytes = text(header + binary + `xref\n1 1\n0 0 f\ntrailer << /Size 4 /Root 1 0 R /XRefStm ${header.length} >>\nstartxref\n${table}\n%%EOF`);
    const { source, storage } = await fixture(bytes);
    const result = await openPdfCrossReference(source, storage, { index: indexOptions });
    expect(await result.index.get(1)).toEqual({ objectNumber: 1, type: "compressed", objectStreamNumber: 7, indexInStream: 3 });
    await result.index.close();
    await source.close();
  });

  it("cleans caller-backed indexes after cancellation inside a pending decoder", async () => {
    const doc = PdfDocument.create(); doc.addPage();
    const { source, storage } = await fixture(doc.save({ objectStreams: "generate" }));
    const controller = new AbortController();
    let started!: () => void;
    const ready = new Promise<void>(resolve => { started = resolve; });
    const returned = vi.fn(async () => ({ done: true as const, value: undefined }));
    const operation = openPdfCrossReference(source, storage, {
      index: indexOptions, signal: controller.signal,
      decodeStream: () => ({ [Symbol.asyncIterator]: () => ({
        next: () => { started(); return new Promise<IteratorResult<Uint8Array>>(() => {}); }, return: returned,
      }) }),
    });
    await ready;
    controller.abort(new Error("cancel xref"));
    await expect(operation).rejects.toThrow("cancel xref");
    await vi.waitFor(async () => {
      expect(returned).toHaveBeenCalledOnce();
      expect(await readFuseDirectory(storage.fs,"/scratch")).toEqual([]);
    });
    await source.close();
  });

  it("uses the shared streaming Flate decoder by default", async () => {
    const doc = PdfDocument.create(); doc.addPage();
    const bytes = doc.save({ objectStreams: "generate" });
    const expected = PdfDocument.load(bytes).cos;
    const { source, storage } = await fixture(bytes);
    const result = await openPdfCrossReference(source, storage, { index: indexOptions });
    for (const [key, entry] of expected.revisions[0]!.entries) expect(await result.index.get(key)).toEqual(entry);
    await result.index.close();
    expect(await readFuseDirectory(storage.fs,"/scratch")).toEqual([]);
    await source.close();
  });

});

it("keeps numeric spellings bounded through startxref, table rows and trailer parsing",async()=>{
 const {CosRangeLexer}=await import("./lexer.js"),number=(value:number)=>"0".repeat(8192)+value;
 const body="%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n";
 const f=await fixture(text(body+`xref\n${number(0)} ${number(2)}\n${number(0)} ${number(65535)} f\n${number(9)} ${number(0)} n\ntrailer << /Root 1 0 R /Size ${number(2)} >>\nstartxref\n${number(body.length)}\n%%EOF`),4096);
 const next=CosRangeLexer.prototype.nextToken;let longest=0;
 const spy=vi.spyOn(CosRangeLexer.prototype,"nextToken").mockImplementation(async function(this:InstanceType<typeof CosRangeLexer>){const token=await next.call(this);if(token?.kind==="number")longest=Math.max(longest,token.raw.length);return token;});
 let opened:Awaited<ReturnType<typeof openPdfCrossReference>>|undefined;
 try{
  opened=await openPdfCrossReference(f.source,f.storage,{compactNumbers:true});
  expect(opened.xrefOffset).toBe(body.length);expect(await opened.index.get(1)).toMatchObject({offset:9});
  expect(longest).toBeLessThanOrEqual(2048);
 }finally{spy.mockRestore();await opened?.index.close();await f.source.close();expect(await readFuseDirectory(f.storage.fs,"/scratch")).toEqual([]);}
});

for (const historical of [false, true]) {
  it(`matches buffered and retained warnings for historical=${historical} xref streams`, async () => {
    const original = readFileSync(new URL("../fixtures/verapdf-ua-incremental-xref.pdf", import.meta.url));
    const bytes = historical ? original : Buffer.concat([original.subarray(0, original.indexOf("%%EOF") + 5), Buffer.from("\n")]);
    const expected = historical ? [] : ["xref entry for the xref stream itself is missing - a common error handled correctly by qpdf and most other applications"];
    const buffered: string[] = [];
    const document = parseCosDocument(bytes, { onWarning: warning => buffered.push(warning) });
    if (!historical) expect(document.revisions[0]!.entries.get(69)).toEqual({ type: "uncompressed", objectNumber: 69, generationNumber: 0, offset: 31807 });
    else expect(document.revisions.at(-1)!.entries.has(69)).toBe(false);
    expect(buffered).toEqual(expected);
    const retained: string[] = [];
    const { source, storage } = await fixture(bytes, 1024);
    try {
      const result = await openPdfCrossReference(source, storage, { onWarning: warning => retained.push(warning) });
      if (!historical) expect(await result.index.get(69)).toEqual({ type: "uncompressed", objectNumber: 69, generationNumber: 0, offset: 31807 });
      await result.index.close();
      expect(retained).toEqual(expected);
      expect(await readFuseDirectory(storage.fs,"/scratch")).toEqual([]);
    } finally { await source.close(); }
  });
}

for (const name of ["loop-self-sparse", "loop-full-table", "loop-two-revisions"] as const) {
  it(`strict readers reject ${name} without retaining partial indexes`, async () => {
    const bytes = text(cycleFixtures[name]);
    const failure = { code: "E_PARSE", message: "loop detected following xref tables" };
    expect(() => parseCosDocument(bytes, { recovery: "strict" })).toThrow(expect.objectContaining(failure));
    const { source, storage } = await fixture(bytes);
    const memoryBudget = new PdfMemoryBudget(1024 * 1024);
    try {
      await expect(openPdfCrossReference(source, { ...storage, memoryBudget }, { index: indexOptions })).rejects.toMatchObject(failure);
      expect(memoryBudget.liveBytes).toBe(0);
      expect(await readFuseDirectory(storage.fs, "/scratch")).toEqual([]);
    } finally { await source.close(); }
  });
}
