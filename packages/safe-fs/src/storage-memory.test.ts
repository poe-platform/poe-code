import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "./fs/memory/index.js";
import { IntegerTable, PagedStorage } from "./storage.js";

function budget(maximum: number) {
  let live = 0;
  return { get liveBytes() { return live; }, reserve(bytes: number) {
    if (bytes > maximum - live) throw new Error("working memory exhausted");
    live += bytes;
    let released = false;
    return () => { if (!released) { released = true; live -= bytes; } };
  } };
}

it("admits storage pages before allocation and shares their allowance until close", async () => {
  const fs = createMemoryFuseFileSystem(), memoryBudget = budget(32768);
  const context = { fs, cwd: "/", env: {}, signal: new AbortController().signal, memoryBudget };
  const first = new PagedStorage(context, 1), second = new PagedStorage(context, 2);
  try {
    await first.append(Uint8Array.of(7));
    expect(memoryBudget.liveBytes).toBe(16384);
    await expect(second.append(Uint8Array.of(8))).rejects.toThrow("working memory exhausted");
    expect(memoryBudget.liveBytes).toBe(16384);
    await first.close();
    await second.append(Uint8Array.of(8));
    expect(memoryBudget.liveBytes).toBe(32768);
  } finally { await first.close(); await second.close(); await fs.destroy(); }
  expect(memoryBudget.liveBytes).toBe(0);
});

it("spills data larger than the allowance and accounts integer-table state", async () => {
  const fs = createMemoryFuseFileSystem(), memoryBudget = budget(65536);
  const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal: new AbortController().signal, memoryBudget });
  const table = new IntegerTable(storage);
  try {
    for (let i = 0; i < 10; i++) await storage.append(new Uint8Array(16384).fill(i));
    expect(await storage.read(8, 4)).toEqual(new Uint8Array(4));
    const pages = memoryBudget.liveBytes;
    for (let i = 0; i < 80; i++) await table.set(BigInt(i), BigInt(i * 10));
    expect(memoryBudget.liveBytes).toBeGreaterThan(pages);
    expect(await table.get(37n)).toBe(370n);
    expect(memoryBudget.liveBytes).toBeLessThanOrEqual(65536);
  } finally { await storage.close(); await fs.destroy(); }
  expect(memoryBudget.liveBytes).toBe(0);
});

it.each(["failure", "cancel"])("releases storage reservations after %s", async mode => {
  const fs = createMemoryFuseFileSystem(), memoryBudget = budget(65536), controller = new AbortController();
  const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal: controller.signal, memoryBudget });
  const reason = new Error("stop backing write");
  try {
    await storage.append(Uint8Array.of(7));
    fs.write = async () => { if (mode === "cancel") controller.abort(reason); throw reason; };
    await expect(storage.append(new Uint8Array(32768))).rejects.toBe(reason);
    expect(memoryBudget.liveBytes).toBeGreaterThan(0);
  } finally { await storage.close(); await fs.destroy(); }
  expect(memoryBudget.liveBytes).toBe(0);
});
