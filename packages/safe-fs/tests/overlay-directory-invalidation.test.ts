import { expect, it, onTestFinished, vi } from "vitest";
import type { FuseDirectoryHandle } from "../src/contracts/fuse.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { mkdirFusePath, removeFusePath } from "../src/fs/fuse-path-mutations.js";
import { writeFuseFile } from "../src/fs/fuse-runtime.js";

const bytes = (value: string) => new TextEncoder().encode(value);
function fixture() {
  const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ upper, lower });
  onTestFinished(async () => { await fs.destroy(); await lower.destroy(); await upper.destroy(); });
  return { fs, upper, lower };
}

it("overlay mutations do not rescan retained idle directory handles", async () => {
  const { fs, upper } = fixture();
  await mkdirFusePath(upper, "/idle"); await mkdirFusePath(upper, "/work");
  const idle = await fs.lookup(fs.root, bytes("idle"));
  const handles: FuseDirectoryHandle[] = [];
  let visits = 0;
  try {
    for (let index = 0; index < 1024; index++) handles.push(await fs.opendir(idle.ino));
    const values = Map.prototype.values;
    const spy = vi.spyOn(Map.prototype, "values").mockImplementation(function (this: Map<unknown, unknown>) {
      const iterator = values.call(this), next = iterator.next.bind(iterator);
      iterator.next = () => {
        const entry = next(), value: unknown = entry.value;
        if (!entry.done && value && typeof value === "object" && "node" in value && "cursor" in value
          && "highWater" in value && typeof value.highWater === "bigint") visits++;
        return entry;
      };
      return iterator;
    });
    try {
      for (let index = 0; index < 64; index++) await writeFuseFile(fs, `/work/file${index}`, new Uint8Array());
    } finally { spy.mockRestore(); }
    await expect(fs.readdir(idle.ino, handles[0]!, 0n, 1)).rejects.toMatchObject({ code: "EAGAIN" });
    expect(visits).toBeLessThan(4096);
  } finally {
    for (const dh of handles) await fs.releasedir(idle.ino, dh);
    await fs.forget(idle.ino, 1);
  }
});

it.each(["upper creation", "lower whiteout"])("overlay %s invalidates idle handles and revisions while fresh handles remain usable", async mutation => {
  const { fs, upper, lower } = fixture();
  await mkdirFusePath(upper, "/idle"); await mkdirFusePath(lower, "/idle");
  await writeFuseFile(lower, "/idle/child", new Uint8Array());
  await writeFuseFile(lower, "/removed", new Uint8Array());
  const idle = await fs.lookup(fs.root, bytes("idle")), dh = await fs.opendir(idle.ino);
  const closedUpper = vi.spyOn(upper, "releasedir"), closedLower = vi.spyOn(lower, "releasedir");
  try {
    expect(await fs.readdir(idle.ino, dh, 0n, 0)).toEqual({ entries: [], eof: false });
    const page = await fs.readdir(idle.ino, dh, 0n, 1);
    expect(page.entries.map(entry => new TextDecoder().decode(entry.name))).toEqual(["child"]);
    if (mutation === "upper creation") await writeFuseFile(fs, "/created", new Uint8Array());
    else await removeFusePath(fs, "/removed");
    expect(idle.attr.revision).toBeDefined();
    expect((await fs.getattr(idle.ino)).revision).not.toBe(idle.attr.revision);
    await expect(fs.getattr(idle.ino, undefined, { expected: idle.attr.revision! })).rejects.toMatchObject({ code: "EAGAIN" });
    for (const maximum of [0, 1]) {
      await expect(fs.readdir(idle.ino, dh, 0n, maximum)).rejects.toMatchObject({ code: "EAGAIN" });
      await expect(fs.readdir(idle.ino, dh, 1n, maximum)).rejects.toMatchObject({ code: "EAGAIN" });
    }
    const fresh = await fs.opendir(idle.ino);
    try {
      const controller = new AbortController(), reason = new Error("cancelled read");
      controller.abort(reason);
      await expect(fs.readdir(idle.ino, fresh, 0n, 1, { signal: controller.signal })).rejects.toBe(reason);
      expect(await fs.readdir(idle.ino, fresh, 0n, 0)).toEqual({ entries: [], eof: false });
      expect((await fs.readdir(idle.ino, fresh, 0n, 1)).entries).toEqual(page.entries);
    } finally { await fs.releasedir(idle.ino, fresh); }
  } finally {
    await fs.releasedir(idle.ino, dh); await fs.forget(idle.ino, 1);
  }
  expect(closedUpper).toHaveBeenCalledTimes(2); expect(closedLower).toHaveBeenCalledTimes(2);
  await expect(fs.readdir(idle.ino, dh, 0n, 0)).rejects.toMatchObject({ code: "EBADF" });
});

it.each([
  ["upper", 0], ["lower", 0], ["upper", 10], ["lower", 10],
] as const)("overlay rejects a directory read invalidated during a %s page of size %i", async (layer, maximum) => {
  const { fs, upper, lower } = fixture();
  for (const backing of [upper, lower]) await mkdirFusePath(backing, "/idle");
  await writeFuseFile(upper, "/idle/upper", bytes("upper"));
  await writeFuseFile(lower, "/idle/lower", bytes("lower"));
  await writeFuseFile(lower, "/idle/removed", bytes("removed"));
  const idle = await fs.lookup(fs.root, bytes("idle")), dh = await fs.opendir(idle.ino);
  const backing = layer === "upper" ? upper : lower, read = backing.readdir.bind(backing);
  let mutated = false;
  const intercepted = vi.spyOn(backing, "readdir").mockImplementation(async (...args) => {
    const page = await read(...args);
    if (!mutated && (maximum ? args[3] > 0 : args[3] === 0)) {
      mutated = true;
      await removeFusePath(fs, "/idle/removed");
    }
    return page;
  });
  try {
    await expect(fs.readdir(idle.ino, dh, 0n, maximum)).rejects.toMatchObject({ code: "EAGAIN" });
    expect(mutated).toBe(true);
    intercepted.mockRestore();
    await expect(fs.readdir(idle.ino, dh, 0n, 10)).rejects.toMatchObject({ code: "EAGAIN" });
    const fresh = await fs.opendir(idle.ino);
    try {
      const page = await fs.readdir(idle.ino, fresh, 0n, 10);
      expect(page.eof).toBe(true);
      expect(page.entries.map(entry => new TextDecoder().decode(entry.name))).toEqual(["upper", "lower"]);
    } finally { await fs.releasedir(idle.ino, fresh); }
  } finally {
    intercepted.mockRestore();
    await fs.releasedir(idle.ino, dh); await fs.forget(idle.ino, 1);
  }
});
