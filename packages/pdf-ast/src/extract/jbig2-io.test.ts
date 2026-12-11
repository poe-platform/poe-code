import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfFileSource } from "../source.js";
import { PdfRetainedJbig2 } from "./retained-jbig2.js";
import { decodeJbig2ToRgba } from "./images.js";

it.each([0, 2])("composes backed symbols with operator %s without repeatedly spilling the destination", async operator => {
  const bytes = new Uint8Array(readFileSync(new URL("../fixtures/jbig2-symbols.0000", import.meta.url)));
  const globals = new Uint8Array(readFileSync(new URL("../fixtures/jbig2-symbols.sym", import.meta.url)));
  const width = 4096, height = 64, view = new DataView(bytes.buffer);
  view.setUint32(11, width); view.setUint32(15, height);
  view.setUint32(42, width); view.setUint32(46, height);
  view.setUint16(59, 512 | (operator << 7));
  const expected = createHash("sha256").update(decodeJbig2ToRgba(bytes, width, height, globals)).digest("hex");
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input", bytes); await writeFuseFile(fs, "/globals", globals);
  const input = await PdfFileSource.open(fs, "/input"), globalSource = await PdfFileSource.open(fs, "/globals");
  const io = { reads: 0, writes: 0 };
  const storage = new PagedStorage({ fs: {
    ...fs,
    async read(...args) { const bytes = await fs.read(...args); io.reads += bytes.length; return bytes; },
    async write(...args) { io.writes += args[3].length; return fs.write!(...args); }
  }, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 2);
  try {
    const image = await PdfRetainedJbig2.open(input, width, height, { globals: globalSource, bitmapStorage: storage, maxWorkingBytes: 576 * 1024 });
    try {
      const hash = createHash("sha256");
      for await (const row of image.rows()) hash.update(row);
      expect(hash.digest("hex")).toBe(expected);
    } finally { image.close(); }
    await storage.close();
    expect(io.reads).toBeLessThan(256 * 1024);
    expect(io.writes).toBeLessThan(192 * 1024);
  } finally {
    await input.close(); await globalSource.close(); await storage.close();
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    await fs.destroy();
  }
});

it("admits the fixed bitmap cache before allocating caller storage", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", readFileSync(new URL("../fixtures/jbig2-generic-stream.bin", import.meta.url)));
  const input = await PdfFileSource.open(fs, "/input");
  const storage = { allocate: vi.fn(), read: vi.fn(), write: vi.fn() };
  try {
    await expect(PdfRetainedJbig2.open(input, 64, 32, { bitmapStorage: storage, maxWorkingBytes: 32768 })).rejects.toThrow("limit");
    expect(storage.allocate).not.toHaveBeenCalled();
  } finally { await input.close(); await fs.destroy(); }
});

it.each(["write", "cancel"])("preserves backing %s failure and cleanup during page initialization", async phase => {
  const bytes = new Uint8Array(readFileSync(new URL("../fixtures/jbig2-generic-stream.bin", import.meta.url)));
  new DataView(bytes.buffer).setUint32(15, 32769);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(phase);
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", bytes);
  const input = await PdfFileSource.open(fs, "/input");
  const storage = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: controller.signal }, 2);
  let written = false;
  try {
    await expect(PdfRetainedJbig2.open(input, 64, 32769, { signal: controller.signal, bitmapStorage: {
      allocate: storage.allocate.bind(storage), read: storage.read.bind(storage),
      async write(at, bytes) {
        await storage.write(at, bytes); written = true;
        if (phase === "cancel") controller.abort(failure);
        else throw failure;
      }
    } })).rejects.toBe(failure);
    expect(written).toBe(true);
  } finally {
    await input.close(); await storage.close();
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    await fs.destroy();
  }
});
