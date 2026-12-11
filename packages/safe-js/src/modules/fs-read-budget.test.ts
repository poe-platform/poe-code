import { writeFuseFile, mkdirFusePath } from "@poe-platform/safe-fs/core";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs";
import { Budget } from "../interp/budget.js";
import { run } from "../run.js";
import { makeFsModule } from "./fs.js";

it("bounds adapter reads before the backend materializes an oversized file", async () => {
  const adapter = createMemoryFuseFileSystem();
  await writeFuseFile(adapter, "/large", new Uint8Array(4096));
  const read = vi.spyOn(adapter, "read");
  await expect(run('import {readFile} from "fs"; return await readFile("/large", "utf8");', {
    modules: { fs: makeFsModule({ adapter: adapter }) }, budget: new Budget({ stringLength: 128, dataSize: 65536 })
  })).rejects.toThrow("EFBIG");
  expect(read).not.toHaveBeenCalled();
});

it("reserves host memory across parallel reads and releases it after failure", async () => {
  const adapter = createMemoryFuseFileSystem();
  for (const name of ["/a", "/b", "/c"]) await writeFuseFile(adapter, name, Uint8Array.of(65));
  const releases: Array<() => void> = [];
  const read = vi.spyOn(adapter, "read").mockImplementation(async () => {
    await new Promise<void>(resolve => { releases.push(resolve); });
    throw new Error("read failed");
  });
  const fs = makeFsModule({ adapter: adapter, hostReadMemoryLimit: 40 });
  const reads = Array.from({ length: 4 }, () => fs.readFile("/a", "utf8"));
  const settled = Promise.allSettled(reads);
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(4));
  await expect(fs.readFile("/b", "utf8")).rejects.toThrow("memory");
  releases.forEach(release => release());
  expect(await settled).toEqual(Array.from({ length: 4 }, () => ({ status: "rejected", reason: expect.any(Error) })));
  read.mockRestore();
  expect(await fs.readFile("/c", "utf8")).toBe("A");
});

it("caps rooted hex reads using the remaining guest data allowance", async () => {
  const adapter = createMemoryFuseFileSystem();
  await mkdirFusePath(adapter, "/root");
  await writeFuseFile(adapter, "/root/large", new Uint8Array(65536));
  const read = vi.spyOn(adapter, "read");
  await expect(run('import {readFile} from "fs"; return await readFile("/root/large", "hex");', {
    modules: { fs: makeFsModule({ adapter: adapter, root: "/root" }) },
    budget: new Budget({ stringLength: 100000, dataSize: 32768 })
  })).rejects.toThrow("EFBIG");
  expect(read).not.toHaveBeenCalled();
});

it("admits small encoded reads", async () => {
  const adapter = createMemoryFuseFileSystem();
  await writeFuseFile(adapter, "/a", new Uint8Array([65, 66]));
  expect(await run('import {readFile} from "fs"; return await readFile("/a", "hex");', {
    modules: { fs: makeFsModule({ adapter: adapter }) }, budget: new Budget({ stringLength: 128, dataSize: 65536 })
  })).toMatchObject({ ok: true, returnValue: "4142" });
});

it("isolates module reservations while cancelled backend reads remain pending", async () => {
  const adapter = createMemoryFuseFileSystem();
  const controller = new AbortController();
  for (const name of ["/a", "/b", "/c"]) await writeFuseFile(adapter, name, Uint8Array.of(65));
  const releases: Array<() => void> = [];
  const read = vi.spyOn(adapter, "read").mockImplementation(async () => {
    await new Promise<void>(resolve => { releases.push(resolve); });
    return new Uint8Array();
  });
  const fs = makeFsModule({ adapter: adapter, signal: controller.signal, hostReadMemoryLimit: 40 });
  const independent = makeFsModule({ adapter: adapter, hostReadMemoryLimit: 40 });
  const cancelled = Promise.allSettled(Array.from({ length: 4 }, () => fs.readFile("/a", "utf8")));
  try {
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(4));
    controller.abort();

    read.mockRestore();
    expect(await independent.readFile("/b", "utf8")).toBe("A");
    expect(releases).toHaveLength(4);
  } finally {
    releases.forEach(release => release());
  }
  expect((await cancelled).every(result => result.status === "rejected")).toBe(true);
  await vi.waitFor(async () => expect(await independent.readFile("/c", "utf8")).toBe("A"));
});
