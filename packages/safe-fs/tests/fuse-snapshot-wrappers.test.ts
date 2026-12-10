import assert from "node:assert/strict";
import { test } from "vitest";
import type { FuseFileSystem } from "../src/contracts/fuse.js";
import { FsError } from "../src/contracts/errors.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/fuse.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { readFuseFile, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { objectPublicationFixture } from "./helpers/object-publication.js";

const bytes = (value: string) => new TextEncoder().encode(value);
const wrappers = ["scope", "quota", "readonly", "mount", "overlay-upper", "overlay-lower", "devices"] as const;
function wrap(kind: typeof wrappers[number], backing: FuseFileSystem, other: FuseFileSystem): FuseFileSystem {
  switch (kind) {
    case "scope": return scopeFuseFileSystem(backing, () => {}, new AbortController().signal);
    case "quota": return createQuotaFuseFileSystem(backing, { maxBytes: 1024 });
    case "readonly": return createReadOnlyFuseFileSystem(backing);
    case "mount": return createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }]);
    case "overlay-upper": return createOverlayFuseFileSystem({ upper: backing, lower: other });
    case "overlay-lower": return createOverlayFuseFileSystem({ upper: other, lower: backing });
    case "devices": return createDeviceFuseFileSystem(backing);
  }
}

for (const kind of wrappers) {
  test(`${kind} retains immutable snapshot bytes and metadata after mutation and forget`, async () => {
    const backing = createMemoryFuseFileSystem(), other = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/file", bytes("before"));
    const fs = wrap(kind, backing, other);
    try {
      const entry = await fs.lookup(fs.root, bytes("file"));
      assert.ok(fs.openSnapshot);
      const fh = await fs.openSnapshot(entry.ino);
      const initial = await fs.getattr(entry.ino, fh);
      await writeFuseFile(backing, "/file", bytes("after-longer"));
      await fs.forget(entry.ino, 1);
      assert.deepEqual(await fs.read(entry.ino, fh, 0n, 32), bytes("before"));
      const retained = await fs.getattr(entry.ino, fh);
      assert.equal(retained.size, initial.size);
      assert.equal(retained.revision, initial.revision);
      assert.equal(await fs.seekEnd!(entry.ino, fh), 6n);
      await assert.rejects(fs.write!(entry.ino, fh, 0n, bytes("x")), error =>
        error instanceof FsError && (error.code === "EBADF" || error.code === "EROFS"));
      await fs.release(entry.ino, fh);
      await assert.rejects(fs.read(entry.ino, fh, 0n, 1), { code: "EBADF" });
    } finally { await fs.destroy(); await backing.destroy(); await other.destroy(); }
  });

  test(`${kind} rejects unsupported snapshots before opening and keeps ordinary streams usable`, async () => {
    const backing = createMemoryFuseFileSystem(), other = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/file", bytes("live"));
    delete backing.openSnapshot;
    let opens = 0;
    const open = backing.open;
    backing.open = (...args) => { opens++; return open(...args); };
    const fs = wrap(kind, backing, other);
    try {
      const entry = await fs.lookup(fs.root, bytes("file"));
      if (kind === "scope" || kind === "readonly") assert.equal(fs.openSnapshot, undefined);
      else {
        assert.ok(fs.openSnapshot);
        await assert.rejects(fs.openSnapshot(entry.ino), { code: "ENOTSUP" });
      }
      assert.equal(opens, 0);
      await fs.forget(entry.ino, 1);
      assert.deepEqual(await readFuseFile(fs, "/file"), bytes("live"));
      assert.equal(opens, 1);
    } finally { await fs.destroy(); await backing.destroy(); await other.destroy(); }
  });

  test(`${kind} discards a snapshot acquired after cancellation`, async () => {
    const backing = createMemoryFuseFileSystem(), other = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/file", bytes("before"));
    const controller = new AbortController(), reason = new Error("snapshot cancelled");
    const snapshot = backing.openSnapshot!;
    let released = 0;
    const release = backing.release;
    backing.openSnapshot = async (ino, controls) => {
      const fh = await snapshot(ino, controls);
      controller.abort(reason);
      return fh;
    };
    backing.release = async (...args) => { released++; assert.equal(args[2]?.discard, true); await release(...args); };
    const fs = wrap(kind, backing, other);
    try {
      const entry = await fs.lookup(fs.root, bytes("file"));
      assert.ok(fs.openSnapshot);
      await assert.rejects(fs.openSnapshot(entry.ino, { signal: controller.signal }), error => error === reason);
      assert.equal(released, 1);
      await fs.forget(entry.ino, 1);
    } finally { await fs.destroy(); await backing.destroy(); await other.destroy(); }
  });
}

test("quota charges retained snapshot generations until release", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", bytes("old!"));
  const fs = createQuotaFuseFileSystem(backing, { maxBytes: 8, maxOpenFiles: 2 });
  try {
    const entry = await fs.lookup(fs.root, bytes("file"));
    const snapshot = await fs.openSnapshot!(entry.ino);
    const writer = await fs.open(entry.ino, { access: "write" });
    await fs.write!(entry.ino, writer, 0n, bytes("new!"));
    await fs.release(entry.ino, writer);
    await assert.rejects(writeFuseFile(fs, "/other", bytes("x")), { code: "ENOSPC" });
    assert.deepEqual(await fs.read(entry.ino, snapshot, 0n, 4), bytes("old!"));
    await fs.release(entry.ino, snapshot);
    await fs.forget(entry.ino, 1);
    await writeFuseFile(fs, "/other", bytes("x"));
  } finally { await fs.destroy(); await backing.destroy(); }
});

test("quota applies open and file-size limits to snapshots", async () => {
  for (const limits of [{ maxOpenFiles: 0 }, { maxFileBytes: 3 }]) {
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/file", bytes("four"));
    const fs = createQuotaFuseFileSystem(backing, limits);
    try {
      const entry = await fs.lookup(fs.root, bytes("file"));
      await assert.rejects(fs.openSnapshot!(entry.ino), { code: "maxOpenFiles" in limits ? "EMFILE" : "EFBIG" });
      await fs.forget(entry.ino, 1);
    } finally { await fs.destroy(); await backing.destroy(); }
  }
});

test("device-only nodes reject snapshots without granting a live handle", async () => {
  const fs = createDeviceFuseFileSystem();
  try {
    const entry = await fs.lookup(fs.root, bytes("null"));
    await assert.rejects(fs.openSnapshot!(entry.ino), { code: "ENOTSUP" });
    await fs.forget(entry.ino, 1);
  } finally { await fs.destroy(); }
});

test("object publication snapshots keep their immutable lease through publication", async () => {
  const { fs, namespace } = await objectPublicationFixture();
  try {
    const entry = await fs.lookup(fs.root, bytes("file"));
    const snapshot = await fs.openSnapshot!(entry.ino);
    const before = await fs.getattr(entry.ino, snapshot);
    const writer = await fs.open(entry.ino, { access: "write" });
    await fs.write!(entry.ino, writer, 0n, bytes("new!"));
    await fs.setattr!(entry.ino, { size: 4n }, writer);
    await fs.flush!(entry.ino, writer);
    await fs.release(entry.ino, writer);
    assert.deepEqual(await fs.read(entry.ino, snapshot, 0n, 8), bytes("original"));
    const retained = await fs.getattr(entry.ino, snapshot);
    assert.equal(retained.revision, before.revision);
    assert.equal(retained.size, before.size);
    assert.equal(await fs.seekEnd!(entry.ino, snapshot), 8n);
    await fs.release(entry.ino, snapshot);
    await fs.forget(entry.ino, 1);
  } finally { await fs.destroy(); await namespace.destroy(); }
});

test("object publication rejects nonfile snapshots before acquiring a backend handle", async () => {
  let opens = 0;
  const { fs, namespace } = await objectPublicationFixture(false, 4, store => {
    const open = store.open;
    store.open = (...args) => { opens++; return open(...args); };
  });
  try {
    await assert.rejects(fs.openSnapshot!(fs.root), { code: "ENOTSUP" });
    await assert.rejects(fs.openReadRange!(fs.root, 0n, 1n), { code: "ENOTSUP" });
    assert.equal(opens, 0);
  } finally { await fs.destroy(); await namespace.destroy(); }
});

test("mount snapshot capability follows the selected backing core", async () => {
  const root = createMemoryFuseFileSystem(), child = createMemoryFuseFileSystem();
  await writeFuseFile(root, "/live", bytes("root"));
  await writeFuseFile(child, "/file", bytes("child"));
  delete root.openSnapshot;
  const fs = createMountFuseFileSystem([
    { path: "/", core: root, readOnly: false },
    { path: "/child", core: child, readOnly: true },
  ]);
  try {
    const live = await fs.lookup(fs.root, bytes("live"));
    await assert.rejects(fs.openSnapshot!(live.ino), { code: "ENOTSUP" });
    await fs.forget(live.ino, 1);
    const directory = await fs.lookup(fs.root, bytes("child"));
    const file = await fs.lookup(directory.ino, bytes("file"));
    const snapshot = await fs.openSnapshot!(file.ino);
    await writeFuseFile(child, "/file", bytes("changed"));
    assert.deepEqual(await fs.read(file.ino, snapshot, 0n, 32), bytes("child"));
    await fs.release(file.ino, snapshot);
    await fs.forget(file.ino, 1);
    await fs.forget(directory.ino, 1);
  } finally { await fs.destroy(); await root.destroy(); await child.destroy(); }
});

test("overlay snapshot keeps its lower generation after copy-up", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", bytes("lower"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  try {
    const entry = await fs.lookup(fs.root, bytes("file"));
    const snapshot = await fs.openSnapshot!(entry.ino);
    const before = await fs.getattr(entry.ino, snapshot);
    await writeFuseFile(fs, "/file", bytes("upper"));
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("upper"));
    assert.deepEqual(await fs.read(entry.ino, snapshot, 0n, 32), bytes("lower"));
    assert.equal((await fs.getattr(entry.ino, snapshot)).revision, before.revision);
    await fs.release(entry.ino, snapshot);
    await fs.forget(entry.ino, 1);
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

for (const kind of wrappers) {
  test(`${kind} forwards read-range bounds and retains read-only handles`, async () => {
    const backing = createMemoryFuseFileSystem(), other = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/file", bytes("before"));
    let opened = 0;
    backing.openReadRange = async (ino, start, end, controls) => {
      assert.equal(start, 2n); assert.equal(end, 5n); opened++;
      return backing.openSnapshot!(ino, controls);
    };
    const fs = wrap(kind, backing, other);
    try {
      const entry = await fs.lookup(fs.root, bytes("file"));
      const fh = await fs.openReadRange!(entry.ino, 2n, 5n);
      await writeFuseFile(backing, "/file", bytes("changed"));
      await fs.forget(entry.ino, 1);
      assert.equal(opened, 1);
      assert.deepEqual(await fs.read(entry.ino, fh, 2n, 2), bytes("fo"));
      assert.equal((await fs.getattr(entry.ino, fh)).size, 6n);
      await assert.rejects(fs.write!(entry.ino, fh, 2n, bytes("x")), error =>
        error instanceof FsError && (error.code === "EBADF" || error.code === "EROFS"));
      await fs.release(entry.ino, fh);
      await assert.rejects(fs.read(entry.ino, fh, 2n, 1), { code: "EBADF" });
    } finally { await fs.destroy(); await backing.destroy(); await other.destroy(); }
  });

  test(`${kind} refuses unsupported ranges before opening`, async () => {
    const backing = createMemoryFuseFileSystem(), other = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/file", bytes("before"));
    let opens = 0;
    const open = backing.open;
    backing.open = (...args) => { opens++; return open(...args); };
    const fs = wrap(kind, backing, other);
    try {
      const entry = await fs.lookup(fs.root, bytes("file"));
      if (kind === "scope" || kind === "readonly") assert.equal(fs.openReadRange, undefined);
      else await assert.rejects(fs.openReadRange!(entry.ino, 1n, 3n), { code: "ENOTSUP" });
      assert.equal(opens, 0);
      await fs.forget(entry.ino, 1);
    } finally { await fs.destroy(); await backing.destroy(); await other.destroy(); }
  });

  test(`${kind} retires a range handle acquired during cancellation`, async () => {
    const backing = createMemoryFuseFileSystem(), other = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/file", bytes("before"));
    const controller = new AbortController();
    let releases = 0;
    const release = backing.release;
    backing.release = async (...args) => { releases++; await release(...args); };
    backing.openReadRange = async (ino, _start, _end, controls) => {
      const fh = await backing.openSnapshot!(ino, controls);
      controller.abort(false);
      return fh;
    };
    const fs = wrap(kind, backing, other);
    try {
      const entry = await fs.lookup(fs.root, bytes("file"));
      await assert.rejects(fs.openReadRange!(entry.ino, 1n, 3n, { signal: controller.signal }), error => error === false);
      assert.equal(releases, 1);
      await fs.forget(entry.ino, 1);
    } finally { await fs.destroy(); await backing.destroy(); await other.destroy(); }
  });
}

test("object publication range handles retain version bytes and absolute bounds", async () => {
  const { fs, namespace } = await objectPublicationFixture();
  try {
    const entry = await fs.lookup(fs.root, bytes("file"));
    const fh = await fs.openReadRange!(entry.ino, 2n, 5n);
    const before = await fs.getattr(entry.ino, fh);
    const writer = await fs.open(entry.ino, { access: "write" });
    await fs.write!(entry.ino, writer, 0n, bytes("new!"));
    await fs.setattr!(entry.ino, { size: 4n }, writer);
    await fs.release(entry.ino, writer);
    assert.deepEqual(await fs.read(entry.ino, fh, 2n, 32), bytes("igi"));
    assert.deepEqual(await fs.read(entry.ino, fh, 5n, 1), new Uint8Array());
    assert.equal((await fs.getattr(entry.ino, fh)).revision, before.revision);
    assert.equal((await fs.getattr(entry.ino, fh)).size, 8n);
    assert.equal((await fs.fileInfo!(entry.ino, fh)).seekable, false);
    await assert.rejects(fs.seekEnd!(entry.ino, fh), { code: "ESPIPE" });
    await assert.rejects(fs.write!(entry.ino, fh, 2n, bytes("x")), { code: "EBADF" });
    await fs.release(entry.ino, fh); await fs.forget(entry.ino, 1);
  } finally { await fs.destroy(); await namespace.destroy(); }
});
