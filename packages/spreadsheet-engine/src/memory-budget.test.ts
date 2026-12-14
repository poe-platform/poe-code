import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createEngine } from "./engine.js";

it.each([
  { limit: 65536, cacheBytes: undefined, outcome: "success" },
  { limit: 131072, cacheBytes: 32768, outcome: "success" },
  { limit: 65536, cacheBytes: 32768, outcome: "memory" },
  { limit: 16383, cacheBytes: undefined, outcome: "memory" },
  { limit: 0, cacheBytes: undefined, outcome: "memory" },
  { limit: 16384, cacheBytes: undefined, outcome: "memory" },
  { limit: 65536, cacheBytes: 131072, outcome: "memory" },
  { limit: 65536, cacheBytes: undefined, outcome: "error" },
  { limit: 65536, cacheBytes: undefined, outcome: "cancel" }
])("accounts retained storage and releases credits: %j", async ({ limit, cacheBytes, outcome }) => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const failure = new Error(outcome === "memory" ? "caller memory limit" : "codec failed");
  let live = 0, peak = 0;
  const memoryBudget = { reserve: vi.fn((bytes: number) => {
    if (live + bytes > limit) throw failure;
    live += bytes; peak = Math.max(peak, live);
    let released = false;
    return () => { expect(released).toBe(false); released = true; live -= bytes; };
  }) };
  const engine = createEngine({
    workingFiles: { fs, directory: "/", ...(cacheBytes === undefined ? {} : { cacheBytes }) },
    codecs: [{ id: "store", description: "fixture", extensions: [], async read(_bytes, context) {
      const store = context.createWorkingStorage!(), start = store.allocate(4 * 16384);
      for (let page = 0; page < 4; page++) await store.write(start + page * 16384, new Uint8Array(16384).fill(page));
      for (let page = 0; page < 4; page++) expect(await store.read(start + page * 16384, 16384)).toEqual(new Uint8Array(16384).fill(page));
      if (outcome === "cancel") controller.abort(failure);
      if (outcome === "error") throw failure;
      return { sheets: [] };
    } }]
  });
  try {
    const operation = { signal: controller.signal, memoryBudget };
    const result = engine.readWorkbook({ kind: "stream", source: [] }, { importType: "store" }, operation);
    if (outcome === "success") await expect(result).resolves.toEqual({ sheets: [] });
    else await expect(result).rejects.toBe(failure);
    expect(memoryBudget.reserve).toHaveBeenCalled();
    if (outcome !== "memory") {
      // The page cache and its auxiliary integer table both reserve caller credits.
      expect(peak).toBeGreaterThan(cacheBytes ?? 16384);
      expect(peak).toBeLessThanOrEqual(limit);
    }
    expect(live).toBe(0);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally { await engine.dispose(); }
});
