import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "./fs/memory/index.js";
import { createQuotaFuseFileSystem } from "./fs/quota/fuse.js";
import { PagedStorage, PagedStorageCache } from "./storage.js";

it.each([16384, 49152, 65536])("spills distant pixel planes without huge files or extra open handles (%i-byte pages)", async pageBytes => {
  const backing = createMemoryFuseFileSystem({ maxFileBytes: 8 * 1024 * 1024 });
  const fs = createQuotaFuseFileSystem(backing, { maxOpenFiles: 1 });
  const cache = new PagedStorageCache(1, pageBytes);
  const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal: new AbortController().signal }, 1, cache);
  const created = vi.spyOn(backing, "createAnonymous");
  const span = 8 * 1024 * 1024;
  storage.allocate(40 * span);
  const addresses = [8, span - 3, span + 7, 31 * span + 19, 39 * span + 31];
  try {
    for (const [index, address] of addresses.entries()) await storage.write(address, Uint8Array.of(index, 251, 19, 83, 42));
    for (const [index, address] of addresses.entries()) expect(await storage.read(address, 5)).toEqual(Uint8Array.of(index, 251, 19, 83, 42));
    expect(await storage.read(20 * span, 5)).toEqual(new Uint8Array(5));
    expect(cache.residentBytes).toBe(pageBytes);
  } finally { await storage.close(); await fs.destroy(); }
  for (const result of created.mock.results) {
    const entry = await result.value;
    await expect(backing.getattr(entry.ino)).rejects.toMatchObject({ code: "EBADF" });
  }
  expect(cache.residentBytes).toBe(0);
  await backing.destroy();
});

it.each(["creation", "reopen"] as const)("reclaims every retained segment after cancellation during %s", async operation => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error("cancel segmented scratch");
  const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal: controller.signal }, 1);
  const create = fs.createAnonymous!;
  const created = vi.spyOn(fs, "createAnonymous");
  const span = 8 * 1024 * 1024;
  storage.allocate(3 * span);
  try {
    await storage.write(8, Uint8Array.of(11));
    await storage.write(span + 8, Uint8Array.of(22));
    if (operation === "creation") {
      created.mockImplementationOnce(async (...args) => {
        const entry = await create(...args);
        controller.abort(reason);
        return entry;
      });
      await expect(storage.write(2 * span + 8, Uint8Array.of(33))).rejects.toBe(reason);
    } else {
      await storage.write(2 * span + 8, Uint8Array.of(33));
      const open = fs.open;
      vi.spyOn(fs, "open").mockImplementationOnce(async (...args) => {
        const handle = await open(...args);
        controller.abort(reason);
        return handle;
      });
      await expect(storage.read(8, 1)).rejects.toBe(reason);
    }
  } finally { await storage.close(); }
  for (const result of created.mock.results) {
    const entry = await result.value;
    await expect(fs.getattr(entry.ino)).rejects.toMatchObject({ code: "EBADF" });
  }
  await fs.destroy();
});
