import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { expect, it, vi } from "vitest";
import { PdfMemoryBudget } from "./memory-budget.js";
import { PdfFileSource } from "./source.js";

it("copies immutable decoded ranges without combining signals", async () => {
  const fs = createMemoryFuseFileSystem();
  const lifetime = new AbortController(), caller = new AbortController();
  const source = await PdfFileSource.fromDecodedStream(fs, "/", [Uint8Array.of(1, 2, 3)],
    { chunkBytes: 16, signal: lifetime.signal });
  const any = vi.spyOn(AbortSignal, "any");
  try {
    const [first, second] = await Promise.all([source.read(0, 2, caller.signal), source.read(1, 16, caller.signal)]);
    expect(first).toEqual(Uint8Array.of(1, 2));
    expect(second).toEqual(Uint8Array.of(2, 3));
    first!.fill(0);
    expect(await source.read(0, 16)).toEqual(Uint8Array.of(1, 2, 3));
    expect(any).not.toHaveBeenCalled();
  } finally { any.mockRestore(); await source.close(); await fs.destroy(); }
});

it.each(["source", "caller"])("checks %s cancellation before copying decoded ranges", async origin => {
  const fs = createMemoryFuseFileSystem();
  const lifetime = new AbortController(), caller = new AbortController();
  const source = await PdfFileSource.fromDecodedStream(fs, "/", [Uint8Array.of(1, 2, 3)],
    { chunkBytes: 16, signal: lifetime.signal });
  try {
    const failure = new Error("stop resident read");
    (origin === "source" ? lifetime : caller).abort(failure);
    await expect(source.read(0, 3, caller.signal)).rejects.toBe(failure);
    await expect(source.read(3, 0, caller.signal)).rejects.toBe(failure);
    if (origin === "caller") expect(await source.read(0, 1)).toEqual(Uint8Array.of(1));
  } finally { await source.close(); await fs.destroy(); }
});

it("finishes accepted decoded reads before close and rejects later reads", async () => {
  const fs = createMemoryFuseFileSystem();
  const source = await PdfFileSource.fromDecodedStream(fs, "/", [Uint8Array.of(1, 2, 3)], { chunkBytes: 16 });
  try {
    const reads = [source.read(0, 3), source.read(2, 3), source.read(4, 3)];
    const closing = source.close();
    await expect(source.read(0, 1)).rejects.toMatchObject({ code: "E_CAPABILITY" });
    expect(await Promise.all(reads)).toEqual([Uint8Array.of(1, 2, 3), Uint8Array.of(3), new Uint8Array()]);
    await closing;
  } finally { await source.close(); await fs.destroy(); }
});

it("admits decoded result bytes before copying and releases them after failure or close", async () => {
  const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(32);
  const source = await PdfFileSource.fromDecodedStream(fs, "/", [new Uint8Array(16).fill(7)],
    { chunkBytes: 16, memoryBudget });
  const release = memoryBudget.reserve(1);
  try {
    await expect(source.read(0, 16)).rejects.toMatchObject({ code: "E_LIMIT" });
    expect(memoryBudget.liveBytes).toBe(17);
    release();
    expect(await source.read(0, 16)).toEqual(new Uint8Array(16).fill(7));
    expect(memoryBudget.liveBytes).toBe(16);
    await expect(source.read(0, 17)).rejects.toMatchObject({ code: "E_LIMIT" });
    await expect(source.read(-1, 1)).rejects.toThrow(RangeError);
    await expect(source.read(0, NaN)).rejects.toThrow(RangeError);
  } finally { release(); await source.close(); await fs.destroy(); }
  expect(memoryBudget.liveBytes).toBe(0);
});
