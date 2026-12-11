import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { defaultStorageCacheBytes, type IntegerTable, type PagedStorageCache } from "@poe-code/safe-fs/storage";
import { withCompareFiles } from "./compare-file.js";
import { runConvertCli, runMontageCli } from "./index.js";

const observed = vi.hoisted(() => ({
    bytes: undefined as number | undefined,
    entries: undefined as number | undefined,
    caches: [] as PagedStorageCache[],
    tables: [] as IntegerTable[],
    capacities: [] as (number | undefined)[]
}));
vi.mock("@poe-code/safe-fs/storage", async importOriginal => {
    const actual = await importOriginal<typeof import("@poe-code/safe-fs/storage")>();
    return { ...actual,
        PagedStorageCache: class extends actual.PagedStorageCache {
            constructor(capacity?: number, pageBytes = 16384) {
                super(capacity ?? (observed.bytes === undefined ? undefined : Math.floor(observed.bytes / pageBytes)), pageBytes);
                observed.capacities.push(capacity); observed.caches.push(this);
            }
        },
        IntegerTable: class extends actual.IntegerTable {
            constructor(storage: ConstructorParameters<typeof actual.IntegerTable>[0], capacity?: number) {
                super(storage, capacity ?? observed.entries);
                observed.capacities.push(capacity); observed.tables.push(this);
            }
        }
    };
});
beforeEach(() => {
    observed.bytes = undefined; observed.entries = undefined;
    observed.caches.length = 0; observed.tables.length = 0; observed.capacities.length = 0;
});

it.each([undefined, 65536, 98304, 131072])("inherits the shared byte budget with coalesced pages: %s", async bytes => {
    observed.bytes = bytes;
    const budget = Math.floor((bytes ?? defaultStorageCacheBytes) / 65536) * 65536;
    const fs = createMemoryFuseFileSystem(), opened = vi.spyOn(fs, "createAnonymous"), released = vi.spyOn(fs, "release");
    const writes = vi.spyOn(fs, "write");
    onTestFinished(() => fs.destroy());
    await withCompareFiles({ filesystem: fs, cwd: "/" }, undefined, new AbortController().signal, async ({ storage }) => {
        const cache = observed.caches[0]!;
        expect(cache.pageBytes).toBe(65536);
        expect(cache.residentBytes).toBe(0);
        // Allocation reserves eight bytes for the absent-pointer sentinel.
        await storage.append(new Uint8Array(budget - 8).fill(37));
        expect(opened).not.toHaveBeenCalled();
        expect(cache.residentBytes).toBe(budget);
        await storage.append(new Uint8Array([42]));
        expect(opened).toHaveBeenCalledTimes(1);
        expect(cache.residentBytes).toBe(budget);
        expect(await storage.read(8, 1)).toEqual(new Uint8Array([37]));
        expect(await storage.read(budget, 1)).toEqual(new Uint8Array([42]));
        expect(writes.mock.calls.some(call => call[3].length === 65536)).toBe(true);
        expect(writes.mock.calls.every(call => call[3].length <= 65536)).toBe(true);
    });
    expect(observed.capacities.every(capacity => capacity === undefined)).toBe(true);
    expect(observed.caches.map(cache => cache.residentBytes)).toEqual([0]);
    expect(released).toHaveBeenCalledTimes(opened.mock.calls.length);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it("releases spilled comparison storage when cancellation interrupts a write", async () => {
    observed.bytes = 65536;
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel scratch");
    const opened = vi.spyOn(fs, "createAnonymous"), released = vi.spyOn(fs, "release"), write = fs.write!.bind(fs);
    onTestFinished(() => fs.destroy());
    vi.spyOn(fs, "write").mockImplementation(async (...args) => { const count = await write(...args); controller.abort(reason); return count; });
    await expect(withCompareFiles({ filesystem: fs, cwd: "/" }, undefined, controller.signal, async ({ storage }) => {
        await storage.append(new Uint8Array(131072));
    })).rejects.toBe(reason);
    expect(opened).toHaveBeenCalledTimes(1);
    expect(released).toHaveBeenCalledTimes(1);
    expect(observed.caches.map(cache => cache.residentBytes)).toEqual([0]);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it.each([2, 7])("inherits table defaults without changing stack, histogram, unique-color or montage output: %i", async entries => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const input = { filesystem: fs, cwd: "/" };
    const pipelines = [
        ["-size", "5x3", "gradient:red-blue", "-duplicate", "3", "-delete", "1-2", "-write", "mpr:frames", "+delete", "mpr:frames", "-unique-colors", "txt:-"],
        ["-size", "5x3", "gradient:red-blue", "-format", "%c", "histogram:info:-"],
        ["-size", "5x3", "gradient:red-blue", "-colorspace", "HSL", "-format", "%c", "histogram:info:-"],
        ["-size", "5x3", "gradient:red-blue", "-evaluate", "Multiply", "0.5", "-format", "%c", "histogram:info:-"]
    ];
    const expected = [];
    for (const args of pipelines) expected.push(await runConvertCli(args, input));
    const montage = ["-size", "2x2", "xc:red", "xc:blue", "-geometry", "+0+0", "-tile", "2x1", "rgba:-"];
    const expectedMontage = await runMontageCli(montage, input);
    observed.entries = entries; observed.bytes = 65536;
    observed.tables.length = 0; observed.capacities.length = 0;
    for (const [index, args] of pipelines.entries()) {
        const result = await runConvertCli(args, input);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result).toEqual(expected[index]);
    }
    const result = await runMontageCli(montage, input);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result).toEqual(expectedMontage);
    expect(observed.tables.length).toBeGreaterThan(10);
    expect(observed.tables.every(table => Reflect.get(table, "maxEntries") === entries)).toBe(true);
    expect(observed.tables.every(table => (Reflect.get(table, "cache") as Map<bigint, unknown>).size <= entries)).toBe(true);
    expect(observed.capacities.every(capacity => capacity === undefined)).toBe(true);
    expect(observed.caches.every(cache => cache.residentBytes === 0)).toBe(true);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
