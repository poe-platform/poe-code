import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "./fs/memory/index.js";
import { PagedStorage } from "./storage.js";

it("returns owned resident reads without allocating intermediate typed-array views", async () => {
  const fs = createMemoryFuseFileSystem();
  const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal: new AbortController().signal }, 1);
  try {
    const position = await storage.append(Uint8Array.of(11, 22, 33));
    const views = vi.spyOn(Uint8Array.prototype, "subarray");
    let bytes: Uint8Array, calls: number;
    try {
      bytes = await storage.read(position + 1, 2);
      calls = views.mock.calls.length;
    } finally { views.mockRestore(); }
    expect(bytes).toEqual(Uint8Array.of(22, 33));
    bytes[0] = 99;
    await storage.write(position + 2, Uint8Array.of(44));
    expect(bytes).toEqual(Uint8Array.of(99, 33));
    expect(await storage.read(position, 3)).toEqual(Uint8Array.of(11, 22, 44));
    expect(calls).toBe(0);
  } finally { await storage.close(); await fs.destroy(); }
});
