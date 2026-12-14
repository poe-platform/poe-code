import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { expect, it, vi } from "vitest";
import { trackAnonymousFiles } from "../../testing/fuse.js";
import { cosArray, cosDict, cosName, cosNumber, cosRef, cosStream, cosString, dictSet } from "../ast.js";
import { PdfMemoryBudget } from "../memory-budget.js";
import { PdfFileSource } from "../source.js";
import { PdfMutableObjectStore } from "./mutable-object-store.js";
import { serializeLinearizedRetainedChunks } from "./retained-linearization.js";
import { serializeCosDocument } from "./writer.js";

for (const qdf of [false, true]) for (const budgeted of [false, true]) it.each([32, 131072, 524288])(`bounds private staging acquisitions for %i stream bytes (qdf=${qdf}, budgeted=${budgeted})`, async length => {
  const fs = createMemoryFuseFileSystem(), live = trackAnonymousFiles(fs);
  const memoryBudget = new PdfMemoryBudget(256 * 1024 * 1024);
  const storage = { fs, directory: "/", ...(budgeted ? { memoryBudget } : {}) }, store = new PdfMutableObjectStore(storage);
  const payload = new Uint8Array(length).fill(32);
  const objects = [
    { objectNumber: 1, generationNumber: 0, value: cosDict({ Type: cosName("Catalog"), Pages: cosRef(2), Note: cosString("metadata ".repeat(100)) }) },
    { objectNumber: 2, generationNumber: 0, value: cosDict({ Type: cosName("Pages"), Kids: cosArray([cosRef(3)]), Count: cosNumber(1) }) },
    { objectNumber: 3, generationNumber: 0, value: cosDict({ Type: cosName("Page"), Parent: cosRef(2), MediaBox: cosArray([0, 0, 100, 100].map(v => cosNumber(v))), Contents: cosRef(4) }) },
    { objectNumber: 4, generationNumber: 0, value: cosStream(payload, { compress: false }) },
  ];
  const options = { rootRef: cosRef(1), linearize: !qdf, qdf, chunkBytes: 16384 };
  const expected = serializeCosDocument({ ...options, objects });
  const getattr = vi.spyOn(fs, "getattr"), read = vi.spyOn(fs, "read");
  const acquire = vi.spyOn(PdfFileSource.prototype, "read");
  let peak = 0;
  const reserve = memoryBudget.reserve.bind(memoryBudget);
  vi.spyOn(memoryBudget, "reserve").mockImplementation(bytes => {
    const release = reserve(bytes); peak = Math.max(peak, memoryBudget.liveBytes); return release;
  });
  try {
    const output = [];
    for await (const chunk of serializeLinearizedRetainedChunks(store, storage, options, async function* () {
      for (const object of objects) yield object.value.kind === "stream"
        ? { ...object, value: object.value.dict, stream: { length, chunks: [payload] } } : object;
    })) {
      output.push(chunk.slice());
      // The consumer owns each yielded chunk; changing it cannot corrupt pages
      // reused by later layout or stream requests.
      chunk.fill(0);
    }
    expect(Buffer.concat(output).equals(expected)).toBe(true);
    const pages = Math.ceil(serializeCosDocument({ rootRef: cosRef(1), objects }).length / options.chunkBytes);
    const acquired = acquire.mock.calls.map(([position]) => position);
    // A resident stage needs one checked acquisition per aligned page, including
    // payload output. Larger stages must evict rather than grow with the file.
    expect(acquired.every(position => position % options.chunkBytes === 0)).toBe(true);
    if (pages <= 16) expect(acquired.length).toBe(new Set(acquired).size);
    else expect(acquired.length).toBeGreaterThan(new Set(acquired).size);
    expect(acquired.length).toBeLessThanOrEqual(pages + 8);
    expect(getattr.mock.calls.length).toBeLessThanOrEqual(3 + 2 * (pages + 8));
    expect(peak).toBeLessThan(600 * 1024);
    expect(read.mock.calls.every(([, , , size]) => size <= options.chunkBytes)).toBe(true);
  } finally { acquire.mockRestore(); await store.close(); await fs.destroy(); }
  expect(live.size).toBe(0);
  expect(memoryBudget.liveBytes).toBe(0);
});

for (const qdf of [false, true]) it.each(["short-io", "read", "mutation", "quota", "cancel", "return", "budget"])(`cleans private parser pages after %s (qdf=${qdf})`, async mode => {
  const { FsError } = await import("@poe-code/safe-fs/contracts");
  const { PdfDocument } = await import("../document.js");
  const { parseCosDocument } = await import("./parser.js");
  const input = PdfDocument.create();
  dictSet(input.addPage().dict, "Contents", input.cos.allocateObject(cosStream(new Uint8Array(65536).fill(32), { compress: false })));
  input.addPage();
  const parsed = parseCosDocument(input.save());
  const fs = createMemoryFuseFileSystem(), live = trackAnonymousFiles(fs), controller = new AbortController();
  const memoryBudget = new PdfMemoryBudget(mode === "budget" ? 32768 : 1024 * 1024);
  const storage = { fs, directory: "/", memoryBudget }, store = new PdfMutableObjectStore(storage);
  const failure = new Error("private stage failed");
  const read = fs.read.bind(fs), write = fs.write!.bind(fs); let reads = 0, injected = false;
  vi.spyOn(fs, "read").mockImplementation(async (...args) => {
    reads++;
    if (mode === "read" && reads === 2) { injected = true; throw failure; }
    if (mode === "short-io") args[3] = Math.min(args[3], 127);
    const bytes = await read(...args);
    if (!injected && (mode === "mutation" || mode === "cancel")) {
      injected = true;
      if (mode === "mutation") await write(args[0], args[1], 0n, Uint8Array.of(0));
      else controller.abort(failure);
    }
    return bytes;
  });
  vi.spyOn(fs, "write").mockImplementation(async (...args) => {
    if (mode === "quota") { injected = true; throw new FsError("ENOSPC"); }
    if (mode === "short-io") args[3] = args[3].subarray(0, 257);
    return write(...args);
  });
  const options = { rootRef: parsed.rootRef, linearize: !qdf, qdf, chunkBytes: 4096, signal: controller.signal };
  const producer = serializeLinearizedRetainedChunks(store, storage, options, async function* () {
    for (const object of parsed.objects.values()) yield object.value.kind === "stream"
      ? { ...object, value: object.value.dict, stream: { length: object.value.rawBytes.length, chunks: [object.value.rawBytes] } } : object;
  });
  try {
    if (mode === "return") {
      expect((await producer.next()).done).toBe(false);
      await producer.return();
    } else {
      const output = (async () => { const chunks = []; for await (const chunk of producer) chunks.push(chunk); return new Uint8Array(Buffer.concat(chunks)); })();
      if (mode === "short-io") expect(Buffer.from(await output).equals(serializeCosDocument({ ...options, objects: [...parsed.objects.values()] }))).toBe(true);
      else if (mode === "budget") await expect(output).rejects.toMatchObject({ code: "E_LIMIT" });
      else if (mode === "mutation") await expect(output).rejects.toMatchObject({ code: "E_CAPABILITY" });
      else if (mode === "quota") await expect(output).rejects.toMatchObject({ code: "ENOSPC" });
      else await expect(output).rejects.toBe(failure);
    }
    if (["read", "mutation", "quota", "cancel"].includes(mode)) expect(injected).toBe(true);
  } finally { await producer.return(); await store.close(); }
  expect(memoryBudget.liveBytes).toBe(0); expect(live.size).toBe(0);
  await fs.destroy();
});
