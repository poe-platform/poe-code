import { symlinkFusePath, statFusePath } from "@poe-platform/safe-fs/runtime-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fs, resetFs, seedFs, readText } from "../testing/filesystem.js";
const { cacheStatus, clearCache, computeIngestKey, readCacheEntry, writeCacheEntry } =
  await import("./cache.js");
const baseEntry = {
  key: "abc123",
  ingestedAt: "2026-04-19T10:00:00.000Z",
  sourceLabel: "docs/memory.md",
  diff: {
    created: ["pages/new-page.md"],
    updated: ["pages/architecture.md"],
    deleted: []
  },
  exitCode: 0,
  durationMs: 1234,
  memoryTokens: 120,
  sourceTokens: 840,
  promptTemplateVersion: "v1",
  agentId: "claude-code@1.2.3"
} satisfies import("./types.js").IngestCacheEntry;
async function withObjectPrototypeProperties<T>(
  properties: Record<string, unknown>,
  callback: () => Promise<T> | T
): Promise<T> {
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries(properties)) {
    originals.set(key, Object.getOwnPropertyDescriptor(Object.prototype, key));
    Object.defineProperty(Object.prototype, key, {
      configurable: true,
      value,
      writable: true
    });
  }
  try {
    return await callback();
  } finally {
    for (const [key, descriptor] of originals) {
      if (descriptor === undefined) {
        delete (Object.prototype as Record<string, unknown>)[key];
      } else {
        Object.defineProperty(Object.prototype, key, descriptor);
      }
    }
  }
}
describe("computeIngestKey", () => {
  it("is deterministic and separates each cache-key component", () => {
    const left = computeIngestKey({
      sourceBytes: Buffer.from("ab"),
      indexMdBytes: Buffer.from("c"),
      promptTemplateVersion: "d",
      agentId: "e"
    });
    const right = computeIngestKey({
      sourceBytes: Buffer.from("a"),
      indexMdBytes: Buffer.from("bc"),
      promptTemplateVersion: "d",
      agentId: "e"
    });
    expect(left).toHaveLength(64);
    expect(left).toMatch(/^[0-9a-f]{64}$/);
    expect(
      computeIngestKey({
        sourceBytes: Buffer.from("ab"),
        indexMdBytes: Buffer.from("c"),
        promptTemplateVersion: "d",
        agentId: "e"
      })
    ).toBe(left);
    expect(right).not.toBe(left);
  });
});
describe("readCacheEntry and writeCacheEntry", () => {
  beforeEach(async () => {
    await resetFs();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  it("writes a cache entry into the ingest cache directory and reads it back", async () => {
    await writeCacheEntry("/repo/.poe-code/memory", baseEntry, { fs });
    await expect(readText("/repo/.poe-code/memory/.cache/ingest/abc123.json")).resolves.toContain(
      '"sourceLabel":"docs/memory.md"'
    );
    await expect(readCacheEntry("/repo/.poe-code/memory", "abc123", { fs })).resolves.toEqual(
      baseEntry
    );
  });
  it("rejects writes through symlinked memory root ancestors", async () => {
    await seedFs({
      "/repo/.keep": "",
      "/outside/.keep": ""
    });
    await symlinkFusePath(fs, "/outside", "/repo/.poe-code");
    await expect(writeCacheEntry("/repo/.poe-code/memory", baseEntry, { fs })).rejects.toThrow(
      /symbolic link/i
    );
    await expect(
      statFusePath(fs, "/outside/memory/.cache/ingest/abc123.json")
    ).rejects.toMatchObject({
      code: "ENOENT"
    });
  });
  it("rejects reads through a symlinked cache directory", async () => {
    await seedFs({
      "/repo/.poe-code/memory/.keep": "",
      "/outside/ingest/abc123.json": JSON.stringify(baseEntry)
    });
    await symlinkFusePath(fs, "/outside", "/repo/.poe-code/memory/.cache");
    await expect(readCacheEntry("/repo/.poe-code/memory", "abc123", { fs })).rejects.toThrow(
      /symbolic link/i
    );
  });
  it("rejects writes through a symlinked ingest cache directory", async () => {
    await seedFs({
      "/repo/.poe-code/memory/.cache/.keep": "",
      "/outside/.keep": ""
    });
    await symlinkFusePath(fs, "/outside", "/repo/.poe-code/memory/.cache/ingest");
    await expect(writeCacheEntry("/repo/.poe-code/memory", baseEntry, { fs })).rejects.toThrow(
      /symbolic link/i
    );
    await expect(statFusePath(fs, "/outside/abc123.json")).rejects.toMatchObject({
      code: "ENOENT"
    });
  });
  it("returns null when the cache entry does not exist", async () => {
    await expect(readCacheEntry("/repo/.poe-code/memory", "missing", { fs })).resolves.toBeNull();
  });
  it("does not treat inherited filesystem error codes as missing cache entries", async () => {
    await seedFs({
      "/repo/.poe-code/memory/.cache/ingest/.keep": ""
    });
    const lookup = fs.lookup;
    vi.spyOn(fs, "lookup").mockImplementation(async (...args) => {
      if (new TextDecoder().decode(args[1]) === "abc123.json") {
        throw new Error("cache permission denied");
      }
      return lookup(...args);
    });
    await withObjectPrototypeProperties({ code: "ENOENT" }, async () => {
      await expect(readCacheEntry("/repo/.poe-code/memory", "abc123", { fs })).rejects.toThrow(
        "cache permission denied"
      );
    });
  });
  it("returns null and warns when the cache entry JSON is malformed", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await seedFs({
      "/repo/.poe-code/memory/.cache/ingest/bad.json": "{not valid json"
    });
    await expect(readCacheEntry("/repo/.poe-code/memory", "bad", { fs })).resolves.toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain('Ignoring ingest cache entry "bad":');
  });
  it("returns null and warns when the cache entry shape is invalid", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await seedFs({
      "/repo/.poe-code/memory/.cache/ingest/bad-shape.json": JSON.stringify({
        key: "bad-shape",
        diff: { created: [], updated: [], deleted: [] }
      })
    });
    await expect(readCacheEntry("/repo/.poe-code/memory", "bad-shape", { fs })).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith(
      'Ignoring ingest cache entry "bad-shape": Expected string at "ingestedAt".'
    );
  });
  it("returns null and warns when the embedded cache key does not match the requested key", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await seedFs({
      "/repo/.poe-code/memory/.cache/ingest/abc123.json": JSON.stringify({
        ...baseEntry,
        key: "other"
      })
    });
    await expect(readCacheEntry("/repo/.poe-code/memory", "abc123", { fs })).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith(
      'Ignoring ingest cache entry "abc123": Cache entry key "other" does not match requested key "abc123".'
    );
  });
  it("returns null and warns when cache entry numeric metadata is impossible", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await seedFs({
      "/repo/.poe-code/memory/.cache/ingest/abc123.json": JSON.stringify({
        ...baseEntry,
        exitCode: 1.5,
        durationMs: -1,
        memoryTokens: -2,
        sourceTokens: -3
      })
    });
    await expect(readCacheEntry("/repo/.poe-code/memory", "abc123", { fs })).resolves.toBeNull();
    expect(warn.mock.calls[0]?.[0]).toContain('Ignoring ingest cache entry "abc123":');
  });
  it("returns null and warns when cache entry fields are inherited", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await seedFs({
      "/repo/.poe-code/memory/.cache/ingest/abc123.json": "{}"
    });
    await withObjectPrototypeProperties(
      baseEntry as unknown as Record<string, unknown>,
      async () => {
        await expect(
          readCacheEntry("/repo/.poe-code/memory", "abc123", { fs })
        ).resolves.toBeNull();
      }
    );
    expect(warn).toHaveBeenCalledWith(
      'Ignoring ingest cache entry "abc123": Expected string at "key".'
    );
  });
  it("rejects traversal cache keys before reading or writing", async () => {
    await seedFs({
      "/repo/.poe-code/memory/victim/secret.json": JSON.stringify(baseEntry)
    });
    await expect(
      readCacheEntry("/repo/.poe-code/memory", "../../victim/secret", { fs })
    ).rejects.toThrow("cannot escape");
    await expect(
      writeCacheEntry(
        "/repo/.poe-code/memory",
        {
          ...baseEntry,
          key: "../../victim/written"
        },
        { fs }
      )
    ).rejects.toThrow("cannot escape");
    await expect(
      statFusePath(fs, "/repo/.poe-code/memory/victim/written.json")
    ).rejects.toMatchObject({
      code: "ENOENT"
    });
  });
  it("preserves a prior cache hit when refresh persistence fails", async () => {
    const cachePath = "/repo/.poe-code/memory/.cache/ingest/abc123.json";
    await seedFs({ [cachePath]: `${JSON.stringify(baseEntry)}\n` });
    const create = fs.create!;
    let doomed: import("@poe-platform/safe-fs/contracts").FuseInode | undefined;
    const write = fs.write!;
    vi.spyOn(fs, "create").mockImplementation(async (...args) => {
      if (new TextDecoder().decode(args[1]).startsWith("abc123.json.")) {
        const entry = await create(...args);
        doomed = entry.ino;
        return entry;
      }
      return create(...args);
    });
    vi.spyOn(fs, "write").mockImplementation(async (...args) => {
      if (args[0] === doomed) {
        await write(args[0], args[1], args[2], new TextEncoder().encode("{"), args[4]);
        throw new Error("cache disk full");
      }
      return write(...args);
    });
    await expect(
      writeCacheEntry("/repo/.poe-code/memory", { ...baseEntry, sourceLabel: "updated" }, { fs })
    ).rejects.toThrow("cache disk full");
    await expect(readCacheEntry("/repo/.poe-code/memory", "abc123", { fs })).resolves.toEqual(
      baseEntry
    );
  });
});
describe("clearCache", () => {
  beforeEach(async () => {
    await resetFs();
    vi.setSystemTime(new Date("2026-04-19T12:00:00.000Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  it("returns zero when the cache directory does not exist", async () => {
    await expect(clearCache("/repo/.poe-code/memory", undefined, { fs })).resolves.toEqual({
      removed: 0
    });
  });
  it("removes the whole cache directory when no age filter is provided", async () => {
    await seedFs({
      "/repo/.poe-code/memory/.cache/ingest/first.json": JSON.stringify(baseEntry),
      "/repo/.poe-code/memory/.cache/ingest/second.json": JSON.stringify({
        ...baseEntry,
        key: "second"
      })
    });
    await expect(clearCache("/repo/.poe-code/memory", undefined, { fs })).resolves.toEqual({
      removed: 2
    });
    await expect(statFusePath(fs, "/repo/.poe-code/memory/.cache")).rejects.toMatchObject({
      code: "ENOENT"
    });
  });
  it("removes only entries older than the requested age", async () => {
    await seedFs({
      "/repo/.poe-code/memory/.cache/ingest/old.json": JSON.stringify({
        ...baseEntry,
        key: "old",
        ingestedAt: "2026-04-19T09:00:00.000Z"
      }),
      "/repo/.poe-code/memory/.cache/ingest/new.json": JSON.stringify({
        ...baseEntry,
        key: "new",
        ingestedAt: "2026-04-19T11:30:00.000Z"
      })
    });
    await expect(
      clearCache("/repo/.poe-code/memory", { olderThanMs: 60 * 60 * 1000 }, { fs })
    ).resolves.toEqual({
      removed: 1
    });
    await expect(
      statFusePath(fs, "/repo/.poe-code/memory/.cache/ingest/old.json")
    ).rejects.toMatchObject({
      code: "ENOENT"
    });
    await expect(readText("/repo/.poe-code/memory/.cache/ingest/new.json")).resolves.toContain(
      '"key":"new"'
    );
  });
  it("rejects filtered cleanup through a symlinked ingest cache directory", async () => {
    const externalEntry = JSON.stringify({
      ...baseEntry,
      key: "old",
      ingestedAt: "2026-04-19T09:00:00.000Z"
    });
    await seedFs({
      "/repo/.poe-code/memory/.cache/.keep": "",
      "/outside/old.json": externalEntry
    });
    await symlinkFusePath(fs, "/outside", "/repo/.poe-code/memory/.cache/ingest");
    await expect(
      clearCache("/repo/.poe-code/memory", { olderThanMs: 60 * 60 * 1000 }, { fs })
    ).rejects.toThrow(/symbolic link/i);
    await expect(readText("/outside/old.json")).resolves.toBe(externalEntry);
  });
  it("restores earlier expired entries when a later filtered removal fails", async () => {
    const root = "/repo/.poe-code/memory";
    await seedFs({
      [`${root}/.cache/ingest/a.json`]: JSON.stringify({
        ...baseEntry,
        key: "a",
        ingestedAt: "2026-04-19T09:00:00.000Z"
      }),
      [`${root}/.cache/ingest/b.json`]: JSON.stringify({
        ...baseEntry,
        key: "b",
        ingestedAt: "2026-04-19T09:00:00.000Z"
      })
    });
    const unlink = fs.unlink!;
    vi.spyOn(fs, "unlink").mockImplementation(async (...args) => {
      if (new TextDecoder().decode(args[1]) === "b.json")
        throw new Error("injected second removal failure");
      return unlink(...args);
    });
    await expect(clearCache(root, { olderThanMs: 60 * 60 * 1000 }, { fs })).rejects.toThrow(
      "injected second removal failure"
    );
    await expect(readText(`${root}/.cache/ingest/a.json`)).resolves.toContain('"key":"a"');
    await expect(readText(`${root}/.cache/ingest/b.json`)).resolves.toContain('"key":"b"');
  });
});
describe("cacheStatus", () => {
  beforeEach(async () => {
    await resetFs();
  });
  it("reports ingest cache entry count and total bytes", async () => {
    await seedFs({
      "/repo/.poe-code/memory/.cache/ingest/a.json": "abc",
      "/repo/.poe-code/memory/.cache/ingest/b.json": "12345",
      "/repo/.poe-code/memory/.cache/ingest/ignore.txt": "ignored"
    });
    await expect(cacheStatus("/repo/.poe-code/memory", { fs })).resolves.toEqual({
      entries: 2,
      bytes: 8
    });
  });
  it("rejects status through a symlinked ingest cache directory", async () => {
    await seedFs({
      "/repo/.poe-code/memory/.cache/.keep": "",
      "/outside/a.json": "abc"
    });
    await symlinkFusePath(fs, "/outside", "/repo/.poe-code/memory/.cache/ingest");
    await expect(cacheStatus("/repo/.poe-code/memory", { fs })).rejects.toThrow(/symbolic link/i);
  });
});
