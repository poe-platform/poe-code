import { afterEach, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import type { PdfXRefEntry } from "../ast.js";
import { trackAnonymousFiles } from "../../testing/fuse.js";
import { PdfObjectIndex } from "./object-index.js";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each([4096, 8192])("stages %i ordered identities once across bounded sort batches", async count => {
  vi.stubGlobal("setTimeout", (callback: () => void) => { queueMicrotask(callback); return 0; });
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  const live = trackAnonymousFiles(fs);
  const create = vi.spyOn(fs, "createAnonymous"), read = vi.spyOn(fs, "read"), write = vi.spyOn(fs, "write");
  function* entries(): Generator<PdfXRefEntry> {
    // Each batch requires sorting, but its range follows the preceding batch.
    for (let start = 0; start < count; start += 32) for (let i = start + 31; i >= start; i--) yield { objectNumber: i, type: "uncompressed", offset: i * 10 };
  }
  const index = await PdfObjectIndex.build(entries(), { fs, directory: "/scratch" }, { runEntries: 32, chunkBytes: 1024, cacheBytes: 1024 });
  try {
    expect(create).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
    expect(write.mock.calls.reduce((sum, args) => sum + args[3].length, 0)).toBe(count * 32);
    expect(write).toHaveBeenCalledTimes(count / 32);
    expect(await index.get(0)).toMatchObject({ offset: 0 });
    expect(await index.get(count - 1)).toMatchObject({ offset: (count - 1) * 10 });
    expect(index.size).toBe(count);
  } finally { await index.close(); await fs.destroy(); }
  expect(live.size).toBe(0);
});

it("admits an ordered index under its exact serialized staging budget", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  const live = trackAnonymousFiles(fs);
  function* entries(): Generator<PdfXRefEntry> { for (let i = 0; i < 16; i++) yield { objectNumber: i, type: "uncompressed", offset: i }; }
  try {
    const index = await PdfObjectIndex.build(entries(), { fs, directory: "/scratch" }, { runEntries: 2, chunkBytes: 64, cacheBytes: 64, maxStagingBytes: 16 * 32 });
    await index.close();
    await expect(PdfObjectIndex.build(entries(), { fs, directory: "/scratch" }, { runEntries: 2, chunkBytes: 64, cacheBytes: 64, maxStagingBytes: 16 * 32 - 1 })).rejects.toMatchObject({ code: "E_LIMIT" });
    expect(live.size).toBe(0);
  } finally { await fs.destroy(); }
});

it.each(["first", "last"] as const)("preserves %s revisions when ordered runs overlap", async duplicate => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  const live = trackAnonymousFiles(fs);
  const entries: PdfXRefEntry[] = [];
  for (const [start, count] of [[20, 17], [0, 45], [30, 3], [10, 40]] as const) {
    for (let i = start; i < start + count; i++) entries.push({ objectNumber: i, type: "uncompressed", offset: entries.length });
    entries.push({ objectNumber: start, type: "free", generationNumber: 2, nextFreeObjectNumber: 0 });
  }
  const expected = new Map<number, PdfXRefEntry>();
  for (const entry of entries) if (duplicate === "last" || !expected.has(entry.objectNumber)) expected.set(entry.objectNumber, entry);
  const index = await PdfObjectIndex.build(entries, { fs, directory: "/scratch" }, { duplicate, runEntries: 2, chunkBytes: 64, cacheBytes: 64 });
  try {
    const actual = []; for await (const entry of index.entries()) actual.push(entry);
    expect(actual).toEqual([...expected.values()].sort((a, b) => a.objectNumber - b.objectNumber).map(entry => entry.type === "uncompressed" ? { ...entry, generationNumber: 0 } : entry));
  } finally { await index.close(); await fs.destroy(); }
  expect(live.size).toBe(0);
});
