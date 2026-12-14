import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "./fs/memory/index.js";
import { PagedStorage, PagedStorageCache } from "./storage.js";

it.each([false, true])("copies a single-page write without creating another borrowed view (shared=%s)", async shared => {
  const fs = createMemoryFuseFileSystem();
  const cache = shared ? new PagedStorageCache(2) : undefined;
  const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal: new AbortController().signal }, 2, cache);
  const backing = new Uint8Array(4096).fill(91);
  const bytes = backing.subarray(17, 1017);
  bytes.fill(37);
  const subarray = vi.spyOn(bytes, "subarray");
  try {
    const position = await storage.append(bytes);
    expect(subarray).not.toHaveBeenCalled();
    bytes.fill(42);
    expect(await storage.read(position, bytes.length)).toEqual(new Uint8Array(bytes.length).fill(37));
    await storage.write(position, bytes);
    expect(subarray).not.toHaveBeenCalled();
    expect(await storage.read(position, bytes.length)).toEqual(new Uint8Array(bytes.length).fill(42));
    expect(backing[16]).toBe(91);
    expect(backing[1017]).toBe(91);
  } finally { await storage.close(); await fs.destroy(); }
  if (cache) expect(cache.residentBytes).toBe(0);
});

it.each([16375, 16376, 16377, 32768])("preserves writes crossing page boundaries (%s bytes)", async length => {
  const fs = createMemoryFuseFileSystem();
  const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal: new AbortController().signal }, 1);
  const bytes = Uint8Array.from({ length }, (_, i) => i % 251);
  try {
    const position = await storage.append(bytes);
    for (let offset = 0; offset < length; offset += 4096) {
      const count = Math.min(4096, length - offset);
      expect(await storage.read(position + offset, count)).toEqual(bytes.subarray(offset, offset + count));
    }
  } finally { await storage.close(); await fs.destroy(); }
});
