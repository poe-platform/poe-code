import assert from "node:assert/strict";
import { test } from "vitest";
import { MemoryFileSystem } from "../src/fs/memory/index.js";
const createMemoryFuseFileSystem = () => new MemoryFileSystem().fuse!;
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { readFuseFile, writeFuseFile } from "../src/fs/fuse-runtime.js";
const bytes = (s: string) => new TextEncoder().encode(s);
for (const nested of [false, true]) for (const existing of [false, true]) {
  test(`mixed mount sync admission (nested=${nested}, existing=${existing})`, async () => {
    const root = createMemoryFuseFileSystem(), data = createMemoryFuseFileSystem(), outer = createMemoryFuseFileSystem();
    const noSync = { ...data }; delete noSync.fsync;
    const inner = createMountFuseFileSystem([
      { path: "/", core: root, readOnly: false },
      { path: "/no-sync", core: noSync, readOnly: false },
    ]);
    const fs = nested ? createMountFuseFileSystem([
      { path: "/", core: outer, readOnly: false },
      { path: "/outer", core: inner, readOnly: false },
    ]) : inner;
    const prefix = nested ? "/outer" : "";
    try {
      if (existing) for (const path of ["/file", "/stream"]) {
        await writeFuseFile(root, path, bytes("old")); await writeFuseFile(data, path, bytes("old"));
      }
      await assert.rejects(writeFuseFile(fs, `${prefix}/no-sync/file`, bytes("new"), { flush: true }), { code: "ENOTSUP" });
      if (existing) assert.deepEqual(await readFuseFile(data, "/file"), bytes("old"));
      else await assert.rejects(data.lookup(data.root, bytes("file")), { code: "ENOENT" });
      let acquired = 0, pulls = 0, closes = 0;
      const source = () => ({
        [Symbol.asyncIterator]() { acquired++; return this; },
        async next() { pulls++; return pulls === 1 ? { done: false as const, value: bytes("new") } : { done: true as const, value: undefined }; },
        async return() { closes++; return { done: true as const, value: undefined }; },
      });
      await assert.rejects(writeFuseFile(fs, `${prefix}/no-sync/stream`, source(), { flush: true }), { code: "ENOTSUP" });
      if (existing) assert.deepEqual(await readFuseFile(data, "/stream"), bytes("old"));
      else await assert.rejects(data.lookup(data.root, bytes("stream")), { code: "ENOENT" });
      assert.equal(acquired, 0); assert.equal(pulls, 0); assert.equal(closes, 0);
      await writeFuseFile(fs, `${prefix}/file`, bytes("new"), { flush: true });
      await writeFuseFile(fs, `${prefix}/stream`, source(), { flush: true });
      assert.deepEqual(await readFuseFile(root, "/file"), bytes("new"));
      assert.deepEqual(await readFuseFile(root, "/stream"), bytes("new"));
      // A normally exhausted iterator does not receive return().
      assert.equal(acquired, 1); assert.equal(pulls, 2); assert.equal(closes, 0);
    } finally { await fs.destroy(); await inner.destroy(); await root.destroy(); await data.destroy(); await outer.destroy(); }
  });
}

import { expect, vi } from "vitest";
import type { FuseFileSystem, FuseOpenOptions } from "../src/contracts/fuse.js";
import { openFuseFile } from "../src/fs/fuse-runtime.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { createOverlayFuseFileSystem as createOverlay } from "../src/fs/overlay/fuse.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/fuse.js";
import { createReadOnlyFileSystem } from "../src/fs/readonly/index.js";
import { WebDavFileSystem } from "../src/fs/webdav/webdav.js";
import { descriptorFileSystem } from "../../safe-bash/src/shell/descriptor-filesystem.js";

const wrappers: Record<string, (fs: FuseFileSystem) => FuseFileSystem> = {
  scope: fs => scopeFuseFileSystem(fs, () => {}, new AbortController().signal),
  devices: fs => createDeviceFuseFileSystem(fs),
  quota: fs => createQuotaFuseFileSystem(fs, { maxBytes: 1024 }),
  mount: fs => createMountFuseFileSystem([{ path: "/", core: fs, readOnly: false }]),
};
for (const [name, wrap] of Object.entries(wrappers)) for (const synchronization of ["data", "all"] as const) {
  test(`${name} preserves ${synchronization} admission for both acquisition paths`, async () => {
    const backing = createMemoryFuseFileSystem();
    const open = vi.spyOn(backing, "open"), create = vi.spyOn(backing, "create");
    const fs = wrap(backing);
    try {
      let file = await openFuseFile(fs, "/file", { flag: "wx", synchronization });
      await file.release();
      expect(create).toHaveBeenLastCalledWith(expect.anything(), bytes("file"), expect.objectContaining({ synchronization }));
      file = await openFuseFile(fs, "/file", { flag: "w", synchronization });
      await file.release();
      expect(open).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ synchronization }));
    } finally { await fs.destroy(); await backing.destroy(); }
  });
  test(`${name} refuses ${synchronization} through mixed mounts before any output acquisition`, async () => {
    const backing = createMemoryFuseFileSystem(), root = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/old", bytes("preserved"));
    const open = vi.spyOn(backing, "open"), create = vi.spyOn(backing, "create"), write = vi.spyOn(backing, "write");
    const unsupported = { ...backing }; delete unsupported.fsync;
    const mount = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/unsupported", core: unsupported, readOnly: false }]);
    const fs = wrap(mount);
    try {
      for (const path of ["old", "new"]) await expect(openFuseFile(fs, `/unsupported/${path}`, { flag: "w", synchronization })).rejects.toMatchObject({ code: "ENOTSUP" });
      expect(open).not.toHaveBeenCalled(); expect(create).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled();
      expect(await readFuseFile(backing, "/old")).toEqual(bytes("preserved"));
      await expect(readFuseFile(backing, "/new")).rejects.toMatchObject({ code: "ENOENT" });
    } finally { await fs.destroy(); await mount.destroy(); await root.destroy(); await backing.destroy(); }
  });
}
for (const synchronization of ["data", "all"] as const) {
  test(`overlay refuses ${synchronization} before copying a lower file`, async () => {
    const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/file", bytes("lower"));
    const unsupported = { ...upper }; delete unsupported.fsync;
    const fs = createOverlayFuseFileSystem({ upper: unsupported, lower });
    const publish = vi.spyOn(unsupported, "publish");
    try {
      await expect(openFuseFile(fs, "/file", { flag: "w", synchronization })).rejects.toMatchObject({ code: "ENOTSUP" });
      await expect(openFuseFile(fs, "/new", { flag: "w", synchronization })).rejects.toMatchObject({ code: "ENOTSUP" });
      expect(publish).not.toHaveBeenCalled();
      await expect(readFuseFile(upper, "/file")).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readFuseFile(lower, "/file")).toEqual(bytes("lower"));
    } finally { await fs.destroy(); await upper.destroy(); await lower.destroy(); }
  });
  test(`read-only wrapper preserves ${synchronization} admission on reads`, async () => {
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/file", bytes("data"));
    const open = vi.spyOn(backing, "open"), fs = createReadOnlyFuseFileSystem(backing);
    try {
      const file = await openFuseFile(fs, "/file", { flag: "r", synchronization });
      await file.release();
      expect(open).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ synchronization }));
    } finally { await fs.destroy(); await backing.destroy(); }
  });
  test(`WebDAV refuses ${synchronization} before transport or acquisition`, async () => {
    const fetch = vi.fn();
    const fs = new WebDavFileSystem({ baseUrl: "https://example.test/dav/", fetch }).fuse!;
    try {
      await expect(Promise.resolve().then(() => fs.open(fs.root, { synchronization }))).rejects.toMatchObject({ code: "ENOTSUP" });
      await expect(fs.create!(fs.root, bytes("new"), { flag: "w", synchronization })).rejects.toMatchObject({ code: "ENOTSUP" });
      expect(fetch).not.toHaveBeenCalled();
    } finally { await fs.destroy(); }
  });
  test(`descriptor ${synchronization} refusal never acquires an input iterator or writes output`, async () => {
    const backing = createMemoryFuseFileSystem(), iterator = vi.fn(), write = vi.fn();
    const devices = createDeviceFuseFileSystem(backing);
    const fs = descriptorFileSystem(devices, { stdin: { [Symbol.asyncIterator]: iterator }, stdout: { write }, stderr: { write } }, 1024, () => { throw new Error("limit"); }, []);
    try {
      for (const path of ["/dev/stdin", "/dev/stdout", "/dev/null"]) await expect(openFuseFile(fs, path, { flag: "r", synchronization })).rejects.toMatchObject({ code: "ENOTSUP" });
      expect(iterator).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled();
    } finally { await fs.destroy(); await devices.destroy(); await backing.destroy(); }
  });
}
test("memory rejects invalid synchronization before create or truncate", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/old", bytes("old"));
  const synchronization = "invalid" as FuseOpenOptions["synchronization"];
  try {
    for (const name of ["old", "new"]) await expect(fs.create!(fs.root, bytes(name), { flag: "w", synchronization })).rejects.toMatchObject({ code: "EINVAL" });
    expect(await readFuseFile(fs, "/old")).toEqual(bytes("old"));
    await expect(readFuseFile(fs, "/new")).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await fs.destroy(); }
});
test("overlay refuses synchronization before copy-up into an unsupported mounted upper", async () => {
  const root = createMemoryFuseFileSystem(), target = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
  const unsupported = { ...target }; delete unsupported.fsync;
  const upper = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/target", core: unsupported, readOnly: false }]);
  const { mkdirFusePath } = await import("../src/fs/fuse-path-mutations.js");
  await mkdirFusePath(lower, "/target");
  await writeFuseFile(lower, "/target/file", bytes("preserved"));
  const fs = createOverlayFuseFileSystem({ upper, lower });
  try {
    await expect(openFuseFile(fs, "/target/file", { flag: "w", synchronization: "all" })).rejects.toMatchObject({ code: "ENOTSUP" });
    await expect(readFuseFile(target, "/file")).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFuseFile(lower, "/target/file")).toEqual(bytes("preserved"));
  } finally { await fs.destroy(); await upper.destroy(); await root.destroy(); await target.destroy(); await lower.destroy(); }
});
for (const synchronization of ["data", "all"] as const) test(`nested overlays admit supported ${synchronization} copy-up without requiring lower synchronization`, async () => {
  const root = createMemoryFuseFileSystem(), target = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem(), empty = createMemoryFuseFileSystem();
  const { mkdirFusePath } = await import("../src/fs/fuse-path-mutations.js");
  await mkdirFusePath(lower, "/target");
  await writeFuseFile(lower, "/target/file", bytes("preserved"));
  const unsupported = { ...lower }; delete unsupported.fsync;
  const mount = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/target", core: target, readOnly: false }]);
  const inner = createOverlayFuseFileSystem({ upper: mount, lower: empty });
  const fs = createOverlayFuseFileSystem({ upper: inner, lower: unsupported });
  const access = vi.spyOn(target, "access"), open = vi.spyOn(target, "open");
  try {
    const file = await openFuseFile(fs, "/target/file", { flag: "a", synchronization });
    await file.release();
    expect(access).toHaveBeenCalledWith(expect.anything(), 2, expect.objectContaining({ synchronization }));
    expect(open).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ synchronization }));
    expect(await readFuseFile(target, "/file")).toEqual(bytes("preserved"));
  } finally { await fs.destroy(); await inner.destroy(); await mount.destroy(); await root.destroy(); await target.destroy(); await lower.destroy(); await empty.destroy(); }
});
test("flush output requests all synchronization before acquisition and performs fsync after writing", async () => {
  const fs = createMemoryFuseFileSystem(), create = vi.spyOn(fs, "create"), fsync = vi.spyOn(fs, "fsync");
  try {
    await writeFuseFile(fs, "/file", bytes("payload"), { flush: true });
    expect(create).toHaveBeenCalledWith(expect.anything(), bytes("file"), expect.objectContaining({ synchronization: "all" }));
    expect(fsync).toHaveBeenCalledWith(expect.anything(), expect.anything(), false, expect.anything());
    expect(await readFuseFile(fs, "/file")).toEqual(bytes("payload"));
  } finally { await fs.destroy(); }
});

function createOverlayFuseFileSystem({ upper, lower }: { upper: FuseFileSystem; lower: FuseFileSystem }) {
  return createOverlay(upper, lower, { whiteouts: new Set(), opaque: new Set(), hidden: new Set(), maxBufferBytes: Infinity, async mutate(_options, operation) { return operation(); } });
}
function createReadOnlyFuseFileSystem(backing: FuseFileSystem) {
 return createReadOnlyFileSystem(Object.create(new MemoryFileSystem(), { fuse: { value: backing } }) as MemoryFileSystem).fuse!;
}
for (const synchronization of ["data", "all"] as const) test(`creating ${synchronization} output copies missing upper directories without requiring lower synchronization`, async () => {
  const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
  const { mkdirFusePath } = await import("../src/fs/fuse-path-mutations.js");
  await mkdirFusePath(lower, "/directory");
  delete lower.fsync;
  const fs = createOverlayFuseFileSystem({ upper, lower });
  try {
    const file = await openFuseFile(fs, "/directory/new", { flag: "wx", synchronization });
    await file.release();
    expect(await readFuseFile(upper, "/directory/new")).toEqual(new Uint8Array());
    await expect(readFuseFile(lower, "/directory/new")).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await fs.destroy(); await upper.destroy(); await lower.destroy(); }
});
