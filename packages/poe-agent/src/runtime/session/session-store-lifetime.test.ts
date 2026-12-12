import { describe, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import { readFuseFile } from "@poe-platform/safe-fs/runtime-core";
import { openRealFuseFileSystem } from "#agent-platform";
import { createJsonlSessionStore } from "./session-store.js";
import type { SessionEntry } from "./entry-types.js";

vi.mock("#agent-platform", async importOriginal => ({
  ...(await importOriginal<typeof import("#agent-platform")>()),
  openRealFuseFileSystem: vi.fn()
}));
const entry: SessionEntry = { kind: "user", id: "one", parentId: null, createdAt: "2026-12-09", text: "hello" };

describe("JSONL native storage lifetime", () => {
  it("borrows injected storage and rejects operations after disposal", async () => {
    const fs = createMemoryFuseFileSystem(), destroy = vi.spyOn(fs, "destroy");
    const store = await createJsonlSessionStore("one", "/sessions", { fs });
    await store.append(entry); await store.dispose(); await store.dispose();
    expect(destroy).not.toHaveBeenCalled();
    expect(new TextDecoder().decode(await readFuseFile(fs, "/sessions/one.jsonl"))).toContain("hello");
    await expect(store.append(entry)).rejects.toThrow("disposed");
    await expect(store.list()).rejects.toThrow("disposed");
  });
  it("closes owned storage exactly once after a failed append and preserves its error", async () => {
    const fs = createMemoryFuseFileSystem(), error = new Error("append failed");
    const destroy = vi.fn(async () => { throw new Error("close failed"); });
    vi.mocked(openRealFuseFileSystem).mockResolvedValueOnce({ ...fs, destroy, append: async () => { throw error; } });
    const store = await createJsonlSessionStore("one", "/sessions");
    await expect(store.append(entry)).rejects.toBe(error);
    await expect(store.dispose()).rejects.toBe(error);
    await expect(store.dispose()).rejects.toBe(error);
    expect(destroy).toHaveBeenCalledOnce();
  });
  it("closes owned storage after failed initialization", async () => {
    const fs = createMemoryFuseFileSystem(), error = new Error("mkdir failed");
    const destroy = vi.fn(async () => { throw new Error("close failed"); });
    vi.mocked(openRealFuseFileSystem).mockResolvedValueOnce({ ...fs, destroy, mkdir: async () => { throw error; } });
    await expect(createJsonlSessionStore("one", "/sessions")).rejects.toBe(error);
    expect(destroy).toHaveBeenCalledOnce();
  });
  it("waits for an admitted read before closing owned storage", async () => {
    const fs = createMemoryFuseFileSystem(), destroy = vi.spyOn(fs, "destroy");
    vi.mocked(openRealFuseFileSystem).mockResolvedValueOnce(fs);
    const store = await createJsonlSessionStore("one", "/sessions");
    await store.append(entry);
    let entered!: () => void, release!: () => void;
    const ready = new Promise<void>(resolve => entered = resolve), blocked = new Promise<void>(resolve => release = resolve);
    const read = fs.read;
    vi.spyOn(fs, "read").mockImplementation(async (...args) => { entered(); await blocked; return read(...args); });
    const listed = store.list();
    await ready;
    const disposed = store.dispose();
    try { await Promise.resolve(); expect(destroy).not.toHaveBeenCalled(); }
    finally { release(); }
    await expect(listed).resolves.toEqual([entry]);
    await disposed;
    expect(destroy).toHaveBeenCalledOnce();
  });
});
