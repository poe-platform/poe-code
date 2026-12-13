import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "./fs/memory/index.js";
import { PagedStorage, PagedStorageCache } from "./storage.js";

it.each([false, true])("writes resident pages without an async turn per page (shared=%s)", async shared => {
  const fs = createMemoryFuseFileSystem();
  const cache = shared ? new PagedStorageCache(17) : undefined;
  const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal: new AbortController().signal }, 17, cache);
  const open = vi.spyOn(fs, "createAnonymous");
  try {
    const bytes = new Uint8Array(16 * 16384), position = await storage.append(bytes);
    bytes.fill(37);
    let pending = true, turns = 0;
    function count() { if (pending) { turns++; queueMicrotask(count); } }
    queueMicrotask(count);
    try { await storage.write(position, bytes); }
    finally { pending = false; }
    expect(turns).toBeLessThan(16);
    expect(open).not.toHaveBeenCalled();
    for (let offset = 0; offset < bytes.length; offset += 16384) {
      const read = await storage.read(position + offset, 16384);
      expect(read.length).toBe(16384);
      expect(read.every(value => value === 37)).toBe(true);
      read.fill(0);
      expect(await storage.read(position + offset, 1)).toEqual(Uint8Array.of(37));
    }
  } finally { await storage.close(); await fs.destroy(); }
  if (cache) expect(cache.residentBytes).toBe(0);
});
