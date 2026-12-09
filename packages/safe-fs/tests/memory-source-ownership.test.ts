import { expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { readFuseFile, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { removeFusePath, setattrFusePath } from "../src/fs/fuse-path-mutations.js";
import { createTrackedMemoryFuseFileSystem, memoryUsage } from "./helpers/memory-ledger.js";

it("admits native reads before acquiring backing handles", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", Uint8Array.of(42));
  const denied = new Error("read budget exhausted");
  const open = vi.spyOn(fs, "open");
  const view = scopeFuseFileSystem(fs, () => { throw denied; }, new AbortController().signal);
  onTestFinished(async () => { await view.destroy(); await fs.destroy(); });
  await expect(readFuseFile(view, "/file")).rejects.toBe(denied);
  expect(open).not.toHaveBeenCalled();
});

it("native reads own copied bytes across caller buffer reuse and filesystems", async () => {
  const source = new Uint8Array(1024 * 1024);
  const payload = source.subarray(100, 1100);
  payload.fill(65);
  const first = createMemoryFuseFileSystem();
  const second = createMemoryFuseFileSystem();
  onTestFinished(async () => { await first.destroy(); await second.destroy(); });
  await writeFuseFile(first, "/first", payload);
  const view = await readFuseFile(first, "/first");
  expect(view.buffer).not.toBe(source.buffer);
  payload.fill(66);
  await writeFuseFile(second, "/second", payload);
  expect(view[20]).toBe(65);
  expect((await readFuseFile(first, "/first"))[20]).toBe(65);
  expect((await readFuseFile(second, "/second"))[20]).toBe(66);
  view.fill(67);
  expect((await readFuseFile(first, "/first"))[20]).toBe(65);
});

it("updates access time on every native read", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/file", Uint8Array.of(65));
  for (let i = 0; i < 65; i++) {
    await setattrFusePath(fs, "/file", { atimeNs: 0n, mtimeNs: 0n });
    await readFuseFile(fs, "/file");
    expect((await statFusePath(fs, "/file")).atimeNs).toBeGreaterThan(0n);
  }
});

it.each(["replace", "append", "grow"])("previously returned bytes stay owned by the reader after %s", async mutation => {
  const fs = createTrackedMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const baseline = memoryUsage(fs);
  const original = new Uint8Array(600).fill(65);
  await writeFuseFile(fs, "/file", original);
  const view = await readFuseFile(fs, "/file");
  if (mutation === "replace") await writeFuseFile(fs, "/file", Uint8Array.of(66));
  else await writeFuseFile(fs, "/file", new Uint8Array(mutation === "grow" ? 70000 : 1).fill(66), { flag: "a" });
  expect(view).toEqual(original);
  const changed = await readFuseFile(fs, "/file");
  expect(changed.at(-1)).toBe(66);
  view.fill(0);
  expect(await readFuseFile(fs, "/file")).toEqual(changed);
  await removeFusePath(fs, "/file");
  expect(memoryUsage(fs)).toEqual(baseline);
});
