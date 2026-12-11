import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { defaultStorageCacheBytes, IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import { createEngine, defaultSsconvertLimits } from "./engine.js";
import { createAxisStorage } from "./workbook/axis-storage.js";
import { ownWorkbookSource } from "./workbook/source.js";

const defaults = vi.hoisted(() => ({ pages: undefined as number | undefined, entries: undefined as number | undefined }));
vi.mock("@poe-code/safe-fs/storage", async importOriginal => {
  const storage = await importOriginal<typeof import("@poe-code/safe-fs/storage")>();
  return { ...storage,
    PagedStorage: vi.fn(function (context: ConstructorParameters<typeof storage.PagedStorage>[0], pages = defaults.pages) {
      return new storage.PagedStorage(context, pages);
    }),
    IntegerTable: vi.fn(function (backing: ConstructorParameters<typeof storage.IntegerTable>[0], entries = defaults.entries) {
      return new storage.IntegerTable(backing, entries);
    })
  };
});

it.each([
  { inheritedPages: undefined, cacheBytes: undefined },
  { inheritedPages: 2, cacheBytes: undefined },
  { inheritedPages: 5, cacheBytes: undefined },
  { inheritedPages: 5, cacheBytes: 16384 },
  { inheritedPages: 2, cacheBytes: 49152 }
])("spills at the effective shared byte budget: %j", async ({ inheritedPages, cacheBytes }) => {
  defaults.pages = inheritedPages;
  const budget = cacheBytes ?? (inheritedPages === undefined ? defaultStorageCacheBytes : inheritedPages * 16384);
  const fs = createMemoryFuseFileSystem(), opened = vi.spyOn(fs, "createAnonymous"), closed = vi.spyOn(fs, "release");
  const engine = createEngine({ workingFiles: { fs, directory: "/", ...(cacheBytes === undefined ? {} : { cacheBytes }) }, codecs: [{
    id: "range", description: "fixture", extensions: [], async readSource(source) {
      expect(source.size).toBe(budget - 7);
      expect(await source.read(0, 1)).toEqual(Uint8Array.of(37));
      expect(await source.read(source.size - 1, 1)).toEqual(Uint8Array.of(42));
      return { sheets: [] };
    }
  }] });
  try {
    await engine.readWorkbook({ kind: "stream", source: (async function* () {
      yield new Uint8Array(budget - 8).fill(37);
      expect(opened).not.toHaveBeenCalled();
      yield Uint8Array.of(42);
      expect(opened).toHaveBeenCalledOnce();
    })() }, { importType: "range" }, { signal: new AbortController().signal });
    expect(closed).toHaveBeenCalledOnce();
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally { await engine.dispose(); defaults.pages = undefined; }
});

it.each([2, 5])("inherits table defaults across all indexes with %i entries", async entries => {
  defaults.entries = entries;
  vi.mocked(IntegerTable).mockClear(); vi.mocked(PagedStorage).mockClear();
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const engine = createEngine({ workingFiles: { fs, directory: "/", cacheBytes: 16384 }, codecs: [{
    id: "tables", description: "fixture", extensions: [], async read(_bytes, context) {
      const store = context.createWorkingStorage!();
      const start = store.allocate((entries + 1) * 16384);
      for (let i = 0; i <= entries; i++) await store.write(start + i * 16384, Uint8Array.of(i));
      expect(await store.read(start, 1)).toEqual(Uint8Array.of(0));
      const cells = Array.from({ length: entries + 1 }, (_, row) => ({ row, column: 0, value: { kind: "number" as const, value: row } }));
      const index = await context.createCellIndex!(cells);
      expect(await index.get(0, 0)).toEqual(cells[0]);
      const axes = createAxisStorage(store, signal), rows = axes.axis();
      for (let i = entries; i >= 0; i--) await rows.add({ index: i });
      expect(await rows.get(0)).toEqual({ index: 0 });
      const source = await ownWorkbookSource({
        metadata: { sheets: [{ id: "s", name: "S", cells: [], rows: [], columns: [] }] },
        async *cells() {}, async *axes(_id, kind) { if (kind === "rows") for (let i = 0; i <= entries; i++) yield { index: i }; }
      }, defaultSsconvertLimits, () => signal.throwIfAborted(), context.createWorkingStorage);
      const replay = [];
      for await (const axis of source.axes!("s", "rows")) replay.push(axis.index);
      expect(replay).toEqual(Array.from({ length: entries + 1 }, (_, i) => i));
      await axes.close(); await store.close(); await index.close();
      return { sheets: [] };
    }
  }] });
  try {
    await engine.readWorkbook({ kind: "stream", source: [] }, { importType: "tables" }, { signal });
    expect(vi.mocked(IntegerTable).mock.calls.length).toBeGreaterThanOrEqual(4);
    for (const call of vi.mocked(IntegerTable).mock.calls) expect(call).toHaveLength(1);
    expect(PagedStorage).toHaveBeenCalledOnce();
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally { await engine.dispose(); defaults.entries = undefined; }
});

it.each([0, -1, 1, 16385, NaN, Infinity, null])("rejects the supplied invalid byte budget %s", cacheBytes => {
  expect(() => createEngine({ workingFiles: { fs: createMemoryFuseFileSystem(), directory: "/", cacheBytes: cacheBytes as number } })).toThrow("working storage configuration");
});
