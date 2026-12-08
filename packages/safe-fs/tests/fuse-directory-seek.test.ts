import assert from "node:assert/strict";
import { test } from "vitest";
import { MemoryFileSystem } from "../src/fs/memory/index.js";
import { OverlayFileSystem } from "../src/fs/overlay/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { ReadOnlyFileSystem } from "../src/fs/readonly/index.js";
import { withFileSystemQuota } from "../src/fs/quota/index.js";

const bytes = (text: string) => new TextEncoder().encode(text);

for (const wrapper of ["memory", "scope", "mount", "devices", "readonly", "quota", "overlay"] as const) {
  test(`${wrapper} retains a readonly directory descriptor for native SEEK_END`, async () => {
    const memory = new MemoryFileSystem();
    const upper = new MemoryFileSystem();
    await memory.mkdir("/directory");
    const backing = memory.fuse!;
    const core = wrapper === "scope" ? scopeFuseFileSystem(backing, () => {}, new AbortController().signal)
      : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }])
      : wrapper === "devices" ? createDeviceFuseFileSystem(backing)
      : wrapper === "readonly" ? new ReadOnlyFileSystem(memory).fuse!
      : wrapper === "quota" ? withFileSystemQuota(memory, { maxBytes: 1024 }).fuse!
      : wrapper === "overlay" ? new OverlayFileSystem({ lower: memory, upper }).fuse! : backing;
    try {
      const entry = await core.lookup(core.root, bytes("directory"));
      const fh = await core.open(entry.ino, { access: "read" });
      await core.forget(entry.ino, 1);
      await memory.rename("/directory", "/old");
      await memory.rmdir("/old");
      await memory.writeFile("/directory", bytes("replacement"));
      assert.equal((await core.getattr(entry.ino, fh)).type, "directory");
      assert.deepEqual(await core.fileInfo!(entry.ino, fh), { seekable: false, appendPosition: false });
      assert.equal(await core.seekEnd!(entry.ino, fh), (1n << 63n) - 1n);
      await assert.rejects(core.read(entry.ino, fh, 0n, 1), { code: "EISDIR" });
      await assert.rejects(core.write!(entry.ino, fh, 0n, bytes("x")), { code: wrapper === "readonly" ? "EROFS" : "EBADF" });
      const controller = new AbortController();
      controller.abort(false);
      await assert.rejects(core.seekEnd!(entry.ino, fh, { signal: controller.signal }), error => error === false);
      await core.release(entry.ino, fh);
      await assert.rejects(core.seekEnd!(entry.ino, fh), { code: "EBADF" });
      assert.deepEqual(await memory.readFile("/directory"), bytes("replacement"));
    } finally { await core.destroy(); await backing.destroy(); await upper.fuse!.destroy(); }
  });
}

for (const access of ["write", "readwrite"] as const) {
  test(`memory refuses ${access} directory descriptors`, async () => {
    const memory = new MemoryFileSystem();
    await memory.mkdir("/directory");
    const core = memory.fuse!;
    try {
      const entry = await core.lookup(core.root, bytes("directory"));
      await assert.rejects(core.open(entry.ino, { access }), { code: "EISDIR" });
    } finally { await core.destroy(); }
  });
}

for (const offset of [0n, 9218868437227405312n, undefined]) {
  test(`overlay preserves backing directory SEEK_END ${String(offset)}`, async () => {
    const memory = new MemoryFileSystem();
    const upper = new MemoryFileSystem();
    await memory.mkdir("/directory");
    const backing = memory.fuse!;
    if (offset === undefined) delete backing.seekEnd;
    else backing.seekEnd = async () => offset;
    const core = new OverlayFileSystem({ lower: memory, upper }).fuse!;
    try {
      const entry = await core.lookup(core.root, bytes("directory"));
      const fh = await core.open(entry.ino);
      if (offset === undefined) await assert.rejects(core.seekEnd!(entry.ino, fh), { code: "ENOTSUP" });
      else assert.equal(await core.seekEnd!(entry.ino, fh), offset);
    } finally { await core.destroy(); await backing.destroy(); await upper.fuse!.destroy(); }
  });
}
