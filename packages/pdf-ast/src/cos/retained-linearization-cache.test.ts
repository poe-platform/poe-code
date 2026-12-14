import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { expect, it, vi } from "vitest";
import { trackAnonymousFiles } from "../../testing/fuse.js";
import { cosArray, cosDict, cosName, cosNumber, cosRef, cosStream } from "../ast.js";
import { PdfMemoryBudget } from "../memory-budget.js";
import { PdfFileSource } from "../source.js";
import { PdfMutableObjectStore } from "./mutable-object-store.js";
import * as parser from "./range-parser.js";
import { serializeLinearizedRetainedChunks } from "./retained-linearization.js";
import { serializeCosDocument } from "./writer.js";

// Observe the private reader at its existing parser boundary, without adding a
// production test hook or changing the parser's behavior.
async function fixture(qdf = false) {
  const fs = createMemoryFuseFileSystem(), live = trackAnonymousFiles(fs), controller = new AbortController();
  const memoryBudget = new PdfMemoryBudget(256 * 1024 * 1024), storage = { fs, directory: "/", memoryBudget };
  const store = new PdfMutableObjectStore(storage), chunkBytes = 16384;
  const payload = Uint8Array.from({ length: 20 * chunkBytes }, (_, index) => index % 251);
  const objects = [
    { objectNumber: 1, generationNumber: 0, value: cosDict({ Type: cosName("Catalog"), Pages: cosRef(2) }) },
    { objectNumber: 2, generationNumber: 0, value: cosDict({ Type: cosName("Pages"), Kids: cosArray([cosRef(3)]), Count: cosNumber(1) }) },
    { objectNumber: 3, generationNumber: 0, value: cosDict({ Type: cosName("Page"), Parent: cosRef(2), Contents: cosRef(4) }) },
    { objectNumber: 4, generationNumber: 0, value: cosStream(payload, { compress: false }) },
  ];
  const staged = serializeCosDocument({ objects, rootRef: cosRef(1) });
  const producer = serializeLinearizedRetainedChunks(store, storage, { rootRef: cosRef(1), chunkBytes, qdf, linearize: !qdf, signal: controller.signal }, async function* () {
    for (const object of objects) yield object.value.kind === "stream"
      ? { ...object, value: object.value.dict, stream: { length: payload.length, chunks: [payload] } } : object;
  });
  let reader: Parameters<typeof parser.parseCosRangeObject>[0] | undefined;
  const parse = parser.parseCosRangeObject;
  const probe = vi.spyOn(parser, "parseCosRangeObject").mockImplementation((source, ...args) => {
    reader = source; return parse(source, ...args);
  });
  try { while (!reader) expect((await producer.next()).done).toBe(false); }
  finally { probe.mockRestore(); }
  return { fs, memoryBudget, controller, reader, staged, chunkBytes, producer, async close() {
    await producer.return(); await store.close();
    expect(memoryBudget.liveBytes).toBe(0); expect(live.size).toBe(0);
    await fs.destroy();
  } };
}

it.each([false, true])("evicts the least recently used of 16 pages and owns cross-page results (qdf=%s)", async qdf => {
  const f = await fixture(qdf), acquire = vi.spyOn(PdfFileSource.prototype, "read");
  try {
    for (let page = 0; page < 16; page++) await f.reader.read(page * f.chunkBytes, 1);
    const resident = f.memoryBudget.liveBytes;
    await f.reader.read(0, 1); // Keep the first page, evict the second.
    await f.reader.read(16 * f.chunkBytes, 1);
    expect(f.memoryBudget.liveBytes).toBe(resident);
    acquire.mockClear();
    await f.reader.read(0, 1);
    expect(acquire).not.toHaveBeenCalled();
    await f.reader.read(f.chunkBytes, 1);
    expect(acquire.mock.calls.map(([position]) => position)).toEqual([f.chunkBytes]);
    const start = 2 * f.chunkBytes - 7, length = f.chunkBytes;
    const result = await f.reader.read(start, length);
    expect(Buffer.from(result).equals(f.staged.subarray(start, start + length))).toBe(true);
    result.fill(0);
    expect(Buffer.from(await f.reader.read(start, length)).equals(f.staged.subarray(start, start + length))).toBe(true);
    // Streaming uses those same owned pages, including unaligned boundaries.
    acquire.mockClear();
    const chunks = [];
    for await (const chunk of f.reader.stream(start, length)) chunks.push(chunk);
    expect(Buffer.concat(chunks).equals(f.staged.subarray(start, start + length))).toBe(true);
    expect(acquire).not.toHaveBeenCalled();
  } finally { acquire.mockRestore(); await f.close(); }
});

it.each(["cached-cancel", "refill-cancel", "refill-error", "mutation", "page-budget", "result-budget"])("releases owned pages and transient reservations after %s", async mode => {
  const f = await fixture(), failure = new Error("private cache failed");
  const acquire = vi.spyOn(PdfFileSource.prototype, "read");
  const reserve = f.memoryBudget.reserve.bind(f.memoryBudget), read = f.fs.read.bind(f.fs);
  let injected = false;
  try {
    await f.reader.read(0, 1);
    acquire.mockClear();
    if (mode === "cached-cancel") {
      // Abort after read's entry check, while it allocates the result for a hit.
      vi.spyOn(f.memoryBudget, "reserve").mockImplementation(bytes => {
        const release = reserve(bytes); injected = true; f.controller.abort(failure); return release;
      });
    } else if (mode.endsWith("budget")) {
      vi.spyOn(f.memoryBudget, "reserve").mockImplementation(bytes => {
        if (bytes === (mode === "page-budget" ? f.chunkBytes : 1)) {
          injected = true; return reserve(f.memoryBudget.maxMemoryBytes);
        }
        return reserve(bytes);
      });
    } else if (mode === "mutation") {
      const getattr = f.fs.getattr.bind(f.fs);
      vi.spyOn(f.fs, "getattr").mockImplementation(async (...args) => {
        if (!injected && args[1] !== undefined) {
          injected = true; await f.fs.write!(args[0], args[1], 0n, Uint8Array.of(0));
        }
        return getattr(...args);
      });
    } else {
      vi.spyOn(f.fs, "read").mockImplementation(async (...args) => {
        injected = true;
        if (mode === "refill-error") throw failure;
        const bytes = await read(...args); f.controller.abort(failure); return bytes;
      });
    }
    const reading = f.reader.read(mode === "cached-cancel" ? 0 : 10 * f.chunkBytes, 1);
    if (mode.endsWith("budget")) await expect(reading).rejects.toMatchObject({ code: "E_LIMIT" });
    else if (mode === "mutation") await expect(reading).rejects.toMatchObject({ code: "E_CAPABILITY" });
    else await expect(reading).rejects.toBe(failure);
    expect(injected).toBe(true);
    if (mode === "cached-cancel" || mode.endsWith("budget")) expect(acquire).not.toHaveBeenCalled();
  } finally { acquire.mockRestore(); await f.close(); }
});
