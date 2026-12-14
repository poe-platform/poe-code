import { describe, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfMemoryBudget } from "./memory-budget.js";
import { PdfFileSource } from "./source.js";

const options = { chunkBytes: 16, cacheBytes: 32 };

describe("PDF source working memory", () => {
  it("streams beyond the allowance with default cache settings", async () => {
    const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(3 * 65536);
    const bytes = new Uint8Array(4 * 65536).fill(37);
    await writeFuseFile(fs, "/input", bytes);
    const source = await PdfFileSource.open(fs, "/input", { memoryBudget });
    try {
      let length = 0;
      for await (const chunk of source.stream()) { expect(chunk.every(value => value === 37)).toBe(true); length += chunk.length; }
      expect(length).toBe(bytes.length);
    } finally { await source.close(); await fs.destroy(); }
    expect(memoryBudget.liveBytes).toBe(0);
  });
  it("rejects before requesting backend bytes", async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", new Uint8Array(64));
    const read = vi.spyOn(fs, "read"), memoryBudget = new PdfMemoryBudget(31);
    const source = await PdfFileSource.open(fs, "/input", { ...options, memoryBudget });
    try {
      await expect(source.read(0, 16)).rejects.toThrow("PDF working-memory byte limit exceeded");
      expect(read).not.toHaveBeenCalled();
      expect(memoryBudget.liveBytes).toBe(0);
    } finally { await source.close(); }
  });

  it("shares reservations across sources and reuses them after cache release", async () => {
    const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(64);
    const bytes = Uint8Array.from({ length: 64 }, (_, i) => i);
    await writeFuseFile(fs, "/input", bytes);
    const a = await PdfFileSource.open(fs, "/input", { ...options, memoryBudget });
    const b = await PdfFileSource.open(fs, "/input", { ...options, memoryBudget });
    try {
      expect(await a.read(0, 16)).toEqual(bytes.slice(0, 16));
      expect(memoryBudget.liveBytes).toBe(16);
      expect(await b.read(16, 16)).toEqual(bytes.slice(16, 32));
      expect(memoryBudget.liveBytes).toBe(32);
      await expect(a.read(32, 16)).rejects.toThrow("PDF working-memory byte limit exceeded");
      await b.releaseCache();
      expect(await a.read(32, 16)).toEqual(bytes.slice(32, 48));
    } finally { await a.close(); await b.close(); }
    expect(memoryBudget.liveBytes).toBe(0);
  });

  it("spills a decoded stream larger than the budget and preserves its bytes", async () => {
    const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(64);
    const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
    const source = await PdfFileSource.fromDecodedStream(fs, "/", [bytes], { ...options, memoryBudget });
    try {
      expect(memoryBudget.liveBytes).toBe(0);
      const actual: number[] = [];
      for await (const chunk of source.stream()) actual.push(...chunk);
      expect(actual).toEqual([...bytes]);
    } finally { await source.close(); }
    expect(memoryBudget.liveBytes).toBe(0);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  });

  it("charges the full allocation for a short resident decoded stream", async () => {
    const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(16);
    const source = await PdfFileSource.fromDecodedStream(fs, "/", [Uint8Array.of(3)], { ...options, memoryBudget });
    expect(memoryBudget.liveBytes).toBe(16);
    await expect(PdfFileSource.fromDecodedStream(fs, "/", [Uint8Array.of(4)], { ...options, memoryBudget })).rejects.toThrow("PDF working-memory");
    await source.close();
    expect(memoryBudget.liveBytes).toBe(0);
  });

  it("releases reservations and scratch when a producer fails or cancels", async () => {
    for (const cancel of [false, true]) {
      const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(64);
      const controller = new AbortController(), failure = new Error("producer stopped");
      async function* input() {
        yield new Uint8Array(32);
        if (cancel) controller.abort(failure);
        throw failure;
      }
      await expect(PdfFileSource.fromDecodedStream(fs, "/", input(), { ...options, memoryBudget, signal: controller.signal })).rejects.toBe(failure);
      expect(memoryBudget.liveBytes).toBe(0);
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
    }
  });

  it("releases cache-fill reservations on a backend failure", async () => {
    const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(48);
    await writeFuseFile(fs, "/input", new Uint8Array(64));
    const failure = new Error("read failed");
    vi.spyOn(fs, "read").mockRejectedValueOnce(failure);
    const source = await PdfFileSource.open(fs, "/input", { ...options, memoryBudget });
    try {
      await expect(source.read(0, 16)).rejects.toBe(failure);
      expect(memoryBudget.liveBytes).toBe(0);
      expect(await source.read(0, 16)).toEqual(new Uint8Array(16));
    } finally { await source.close(); }
    expect(memoryBudget.liveBytes).toBe(0);
  });

  it("admits simultaneous staging against the same live allowance", async () => {
    const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(48);
    let resume!: () => void, entered!: () => void;
    const waiting = new Promise<void>(resolve => { resume = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    async function* input() { entered(); await waiting; yield Uint8Array.of(7); }
    const pending = PdfFileSource.fromStream(fs, "/", input(), { ...options, memoryBudget });
    await started;
    try {
      expect(memoryBudget.liveBytes).toBe(32);
      await expect(PdfFileSource.fromStream(fs, "/", [Uint8Array.of(8)], { ...options, memoryBudget })).rejects.toThrow("PDF working-memory");
      expect(memoryBudget.liveBytes).toBe(32);
    } finally { resume(); }
    const source = await pending;
    expect(memoryBudget.liveBytes).toBe(0);
    try { expect(await source.read(0, 1)).toEqual(Uint8Array.of(7)); }
    finally { await source.close(); }
    expect(memoryBudget.liveBytes).toBe(0);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  });

  it("releases an interrupted read before reusing the allowance", async () => {
    const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(48);
    const controller = new AbortController(), failure = new Error("cancel read");
    await writeFuseFile(fs, "/input", new Uint8Array(64));
    vi.spyOn(fs, "read").mockImplementationOnce(async () => {
      controller.abort(failure);
      return new Uint8Array(16);
    });
    const source = await PdfFileSource.open(fs, "/input", { ...options, memoryBudget, signal: controller.signal });
    await expect(source.read(0, 16)).rejects.toBe(failure);
    expect(memoryBudget.liveBytes).toBe(0);
    await source.close();
  });

  it.each([-1, 0.5, NaN, -Infinity, Number.MAX_SAFE_INTEGER + 1])("rejects invalid budget %s", value => {
    expect(() => new PdfMemoryBudget(value)).toThrow(RangeError);
  });

  it("treats zero as no allocation and omission as unlimited", () => {
    expect(() => new PdfMemoryBudget(0).reserve(1)).toThrow("PDF working-memory");
    const budget = new PdfMemoryBudget(), release = budget.reserve(128);
    expect(budget.liveBytes).toBe(128);
    release(); release();
    expect(budget.liveBytes).toBe(0);
  });
});
