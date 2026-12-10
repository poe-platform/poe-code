import { linkFusePath, mkdirFusePath, readFuseFile, readFuseFileStream, removeFusePath, renameFusePath, resolveFusePath, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "../../../safe-fs/src/contracts/errors.js";
import { createMemoryFuseFileSystem } from "../../../safe-fs/src/fs/memory/index.js";

const code = (expected: string, syscall?: string) => (error: unknown): boolean =>
  error instanceof FsError && error.code === expected && (syscall === undefined || error.syscall === syscall);

for (const populated of [false, true]) {
  for (const path of ["/", "/d", "/d/", "/s", "/s/"]) {
    test(`Memory ext4 64-bit htree directory EOF: ${path}, populated=${populated}`, async context => {
      const filesystem = createMemoryFuseFileSystem();
      context.after(() => filesystem.destroy());
      await mkdirFusePath(filesystem, "/d");
      await symlinkFusePath(filesystem, "d", "/s");
      if (populated) {
        await writeFuseFile(filesystem, "/d/file", Uint8Array.of(1, 2, 3));
        await mkdirFusePath(filesystem, "/d/child");
      }
      await setattrFusePath(filesystem, path, { atimeNs: 10_000_000n, mtimeNs: 20_000_000n });
      const entry = await resolveFusePath(filesystem, path);
      const before = await filesystem.getattr(entry.ino);
      const fh = await filesystem.open(entry.ino, { access: "read" });
      await entry.forget();
      for (let attempt = 0; attempt < 3; attempt++) {
        assert.equal(await filesystem.seekEnd!(entry.ino, fh), 9223372036854775807n);
      }
      assert.equal(before.size, 0n);
      assert.deepEqual(await filesystem.getattr(entry.ino, fh), before);
      assert.deepEqual(await statFusePath(filesystem, path), before);
      await assert.rejects(filesystem.read(entry.ino, fh, 0n, 1), code("EISDIR", "read"));
      await filesystem.release(entry.ino, fh);
      await assert.rejects(filesystem.seekEnd!(entry.ino, fh), code("EBADF", "lseek"));
      assert.deepEqual(await statFusePath(filesystem, path), before);
    });
  }
}

test("Memory directory EOF stays on the retained inode across rename, removal and file replacement", async context => {
  const filesystem = createMemoryFuseFileSystem();
  context.after(() => filesystem.destroy());
  await mkdirFusePath(filesystem, "/d");
  await mkdirFusePath(filesystem, "/d/child");
  await symlinkFusePath(filesystem, "d", "/s");
  const entry = await resolveFusePath(filesystem, "/s");
  const fh = await filesystem.open(entry.ino, { access: "read" });
  await entry.forget();
  const original = await filesystem.getattr(entry.ino, fh);
  await renameFusePath(filesystem, "/d", "/old");
  await writeFuseFile(filesystem, "/d", Uint8Array.of(9));
  await removeFusePath(filesystem, "/s");
  await symlinkFusePath(filesystem, "d", "/s");
  await setattrFusePath(filesystem, "/old", { mode: 0 });
  assert.equal(await filesystem.seekEnd!(entry.ino, fh), 9223372036854775807n);
  assert.equal((await filesystem.getattr(entry.ino, fh)).ino, original.ino);
  await setattrFusePath(filesystem, "/old", { mode: 0o700 });
  await removeFusePath(filesystem, "/old", { recursive: true });
  const removed = await filesystem.getattr(entry.ino, fh);
  assert.equal(removed.nlink, 0n);
  assert.equal(removed.ino, original.ino);
  assert.equal(removed.identityDomain, original.identityDomain);
  assert.deepEqual(await readFuseFile(filesystem, "/d"), Uint8Array.of(9));
  filesystem.lookup = async () => assert.fail("retained seek must not resolve a replacement path");
  assert.equal(await filesystem.seekEnd!(entry.ino, fh), 9223372036854775807n);
  assert.deepEqual(await filesystem.getattr(entry.ino, fh), removed);
  await assert.rejects(filesystem.read(entry.ino, fh, 0n, 1), code("EISDIR"));
  await filesystem.release(entry.ino, fh);
});

for (const access of ["read", "readwrite"] as const) {
  test(`Memory retained file EOF follows live inode data, not pathname or snapshots: ${access}`, async context => {
    const filesystem = createMemoryFuseFileSystem();
    context.after(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/f", Uint8Array.of(1, 2, 3));
    await linkFusePath(filesystem, "/f", "/alias");
    const entry = await resolveFusePath(filesystem, "/f");
    const reader = await filesystem.open(entry.ino, { access });
    const writer = await filesystem.open(entry.ino, { access: "write" });
    await entry.forget();
    const original = await filesystem.getattr(entry.ino, reader);
    assert.equal(Reflect.set(original, "size", 99n), true);
    assert.equal(original.size, 99n);
    assert.equal(await filesystem.seekEnd!(entry.ino, reader), 3n);
    assert.equal(await filesystem.seekEnd!(entry.ino, writer), 3n);
    assert.deepEqual(await filesystem.read(entry.ino, reader, 0n, 2), Uint8Array.of(1, 2));
    await renameFusePath(filesystem, "/f", "/old");
    await writeFuseFile(filesystem, "/f", Uint8Array.of(9));
    await writeFuseFile(filesystem, "/alias", Uint8Array.of(4), { flag: "a" });
    assert.equal(await filesystem.seekEnd!(entry.ino, reader), 4n);
    assert.equal(await filesystem.seekEnd!(entry.ino, writer), 4n);
    await removeFusePath(filesystem, "/old");
    await removeFusePath(filesystem, "/alias");
    assert.deepEqual(await readFuseFile(filesystem, "/f"), Uint8Array.of(9));
    filesystem.lookup = async () => assert.fail("retained I/O must not resolve a replacement path");
    await filesystem.setattr!(entry.ino, { size: 6n }, writer);
    assert.equal(await filesystem.seekEnd!(entry.ino, reader), 6n);
    assert.equal(await filesystem.seekEnd!(entry.ino, writer), 6n);
    assert.deepEqual(await filesystem.read(entry.ino, reader, 0n, 6), Uint8Array.of(1, 2, 3, 4, 0, 0));
    await filesystem.setattr!(entry.ino, { size: 0n }, writer);
    assert.equal(await filesystem.seekEnd!(entry.ino, reader), 0n);
    assert.equal(await filesystem.seekEnd!(entry.ino, writer), 0n);
    assert.equal((await filesystem.getattr(entry.ino, reader)).ino, original.ino);
    assert.equal((await filesystem.getattr(entry.ino, writer)).nlink, 0n);
    await filesystem.release(entry.ino, reader);
    await filesystem.release(entry.ino, writer);
    await assert.rejects(filesystem.getattr(entry.ino), code("EBADF"));
  });
}

for (const kind of ["directory", "reader", "writer"] as const) {
  test(`Memory retained ${kind} EOF closes admission and releases ownership once`, async context => {
    const filesystem = createMemoryFuseFileSystem({ maxMetadataUnits: 4, maxRetainedBytes: 5 });
    context.after(() => filesystem.destroy());
    if (kind === "directory") await mkdirFusePath(filesystem, "/f");
    else await writeFuseFile(filesystem, "/f", Uint8Array.of(1, 2, 3));
    const entry = await resolveFusePath(filesystem, "/f");
    const fh = await filesystem.open(entry.ino, { access: kind === "writer" ? "write" : "read" });
    await entry.forget();
    const admitted = filesystem.seekEnd!(entry.ino, fh);
    if (kind === "directory") await filesystem.rmdir!(filesystem.root, new TextEncoder().encode("f"));
    else await removeFusePath(filesystem, "/f");
    await assert.rejects(mkdirFusePath(filesystem, "/f"), code("ENOSPC"));
    const released = filesystem.release(entry.ino, fh);
    assert.equal(await admitted, kind === "directory" ? 9223372036854775807n : 3n);
    await assert.rejects(filesystem.seekEnd!(entry.ino, fh), code("EBADF", "lseek"));
    await released;
    await assert.rejects(filesystem.release(entry.ino, fh), code("EBADF", "release"));
    await assert.rejects(filesystem.getattr(entry.ino), code("EBADF"));
    await writeFuseFile(filesystem, "/f", Uint8Array.of(1, 2, 3));
    assert.deepEqual(await readFuseFile(filesystem, "/f"), Uint8Array.of(1, 2, 3));
  });

  test(`Memory retained ${kind} EOF finishes admitted work across release in operation options`, async context => {
    const filesystem = createMemoryFuseFileSystem();
    context.after(() => filesystem.destroy());
    if (kind === "directory") await mkdirFusePath(filesystem, "/f");
    else await writeFuseFile(filesystem, "/f", Uint8Array.of(1));
    const entry = await resolveFusePath(filesystem, "/f");
    const fh = await filesystem.open(entry.ino, { access: kind === "writer" ? "write" : "read" });
    await entry.forget();
    const controller = new AbortController();
    let released: Promise<void> | undefined;
    assert.equal(await filesystem.seekEnd!(entry.ino, fh, {
      get signal() { released = filesystem.release(entry.ino, fh); return controller.signal; },
    }), kind === "directory" ? 9223372036854775807n : 1n);
    assert.ok(released);
    await released;
    await assert.rejects(filesystem.seekEnd!(entry.ino, fh), code("EBADF", "lseek"));
  });

  for (const reason of [null, false, 0, "", NaN, new Error("cancel seek")]) {
    test(`Memory retained ${kind} EOF preserves cancellation identity: ${String(reason)}`, async context => {
      const filesystem = createMemoryFuseFileSystem({ maxMetadataUnits: 4 });
      context.after(() => filesystem.destroy());
      if (kind === "directory") await mkdirFusePath(filesystem, "/f");
      else await writeFuseFile(filesystem, "/f", Uint8Array.of(1));
      const entry = await resolveFusePath(filesystem, "/f");
      const fh = await filesystem.open(entry.ino, { access: kind === "writer" ? "write" : "read" });
      await entry.forget();
      const before = await filesystem.getattr(entry.ino, fh);
      const controller = new AbortController();
      const options = { get signal() { controller.abort(reason); return controller.signal; } };
      await assert.rejects(filesystem.seekEnd!(entry.ino, fh, options), error => Object.is(error, reason));
      assert.deepEqual(await filesystem.getattr(entry.ino, fh), before);
      await assert.rejects(filesystem.open(entry.ino, { access: "read" }), code("ENOSPC"));
      assert.equal(await filesystem.seekEnd!(entry.ino, fh), kind === "directory" ? 9223372036854775807n : 1n);
      await filesystem.release(entry.ino, fh);
      await assert.rejects(filesystem.seekEnd!(entry.ino, fh, { signal: controller.signal }), code("EBADF", "lseek"));
      const reopened = await resolveFusePath(filesystem, "/f");
      const replacement = await filesystem.open(reopened.ino, { access: "read" });
      await reopened.forget();
      assert.equal(await filesystem.seekEnd!(reopened.ino, replacement), kind === "directory" ? 9223372036854775807n : 1n);
      await filesystem.release(reopened.ino, replacement);
    });
  }
}

test("Memory retained EOF releases unlinked file bytes for the next allocation", async context => {
  const filesystem = createMemoryFuseFileSystem({ maxRetainedBytes: 5 });
  context.after(() => filesystem.destroy());
  await writeFuseFile(filesystem, "/f", Uint8Array.of(1, 2, 3));
  const entry = await resolveFusePath(filesystem, "/f");
  const fh = await filesystem.open(entry.ino, { access: "read" });
  await entry.forget();
  await removeFusePath(filesystem, "/f");
  assert.equal(await filesystem.seekEnd!(entry.ino, fh), 3n);
  await assert.rejects(writeFuseFile(filesystem, "/g", Uint8Array.of(4, 5, 6)), code("ENOSPC"));
  assert.deepEqual(await filesystem.read(entry.ino, fh, 0n, 3), Uint8Array.of(1, 2, 3));
  await filesystem.release(entry.ino, fh);
  await writeFuseFile(filesystem, "/g", Uint8Array.of(4, 5, 6));
  assert.deepEqual(await readFuseFile(filesystem, "/g"), Uint8Array.of(4, 5, 6));
});

test("Memory directory EOF does not consume file allocation or relax read/write admission", async context => {
  const filesystem = createMemoryFuseFileSystem({ maxFileBytes: 0, maxRetainedBytes: 2, maxMetadataUnits: 4 });
  context.after(() => filesystem.destroy());
  await mkdirFusePath(filesystem, "/d");
  const entry = await resolveFusePath(filesystem, "/d");
  await assert.rejects(readFuseFile(filesystem, "/d"), code("EISDIR"));
  await assert.rejects(readFuseFileStream(filesystem, "/d")[Symbol.asyncIterator]().next(), code("EISDIR"));
  for (const access of ["write", "readwrite"] as const) {
    await assert.rejects(filesystem.open(entry.ino, { access }), code("EISDIR"));
  }
  await filesystem.setattr!(entry.ino, { mode: 0 });
  await assert.rejects(filesystem.open(entry.ino, { access: "read" }), code("EACCES"));
  await filesystem.setattr!(entry.ino, { mode: 0o400 });
  const fh = await filesystem.open(entry.ino, { access: "read" });
  await filesystem.setattr!(entry.ino, { mode: 0 });
  assert.equal(await filesystem.seekEnd!(entry.ino, fh), 9223372036854775807n);
  await assert.rejects(filesystem.open(entry.ino, { access: "read" }), code("EACCES"));
  await filesystem.setattr!(entry.ino, { mode: 0o400 });
  await assert.rejects(filesystem.open(entry.ino, { access: "read" }), code("ENOSPC"));
  await filesystem.release(entry.ino, fh);
  const reopened = await filesystem.open(entry.ino, { access: "read" });
  assert.equal(await filesystem.seekEnd!(entry.ino, reopened), 9223372036854775807n);
  await filesystem.release(entry.ino, reopened);
  await entry.forget();
});

for (const access of ["read", "write", "readwrite"] as const) {
  for (const invalid of ["foreign inode", "foreign handle", "mismatched inode", "released handle"] as const) {
    test(`Memory retained ${access} seek rejects ${invalid}`, async context => {
      const filesystem = createMemoryFuseFileSystem();
      const peer = createMemoryFuseFileSystem();
      context.after(() => filesystem.destroy());
      context.after(() => peer.destroy());
      await writeFuseFile(filesystem, "/f", Uint8Array.of(1));
      await writeFuseFile(filesystem, "/g", Uint8Array.of(2, 3));
      await writeFuseFile(peer, "/f", Uint8Array.of(4, 5, 6));
      const entry = await resolveFusePath(filesystem, "/f");
      const other = await resolveFusePath(filesystem, "/g");
      const foreign = await resolveFusePath(peer, "/f");
      const fh = await filesystem.open(entry.ino, { access });
      const foreignHandle = await peer.open(foreign.ino, { access });
      if (invalid === "released handle") await filesystem.release(entry.ino, fh);
      await assert.rejects(filesystem.seekEnd!(
        invalid === "foreign inode" ? foreign.ino : invalid === "mismatched inode" ? other.ino : entry.ino,
        invalid === "foreign handle" ? foreignHandle : fh,
      ), code("EBADF", "lseek"));
      if (invalid !== "released handle") {
        assert.equal(await filesystem.seekEnd!(entry.ino, fh), 1n);
        await filesystem.release(entry.ino, fh);
      }
      assert.equal(await peer.seekEnd!(foreign.ino, foreignHandle), 3n);
      await peer.release(foreign.ino, foreignHandle);
      await entry.forget();
      await other.forget();
      await foreign.forget();
      assert.deepEqual(await readFuseFile(filesystem, "/f"), Uint8Array.of(1));
      assert.deepEqual(await readFuseFile(filesystem, "/g"), Uint8Array.of(2, 3));
      assert.deepEqual(await readFuseFile(peer, "/f"), Uint8Array.of(4, 5, 6));
    });
  }
}

test("Memory retained EOF does not acquire replacement paths or require renewed file permissions", async context => {
  const filesystem = createMemoryFuseFileSystem();
  context.after(() => filesystem.destroy());
  await writeFuseFile(filesystem, "/f", Uint8Array.of(1), { mode: 0o600 });
  const entry = await resolveFusePath(filesystem, "/f");
  const reader = await filesystem.open(entry.ino, { access: "read" });
  const writer = await filesystem.open(entry.ino, { access: "write" });
  await filesystem.setattr!(entry.ino, { mode: 0 });
  await assert.rejects(filesystem.open(entry.ino, { access: "read" }), code("EACCES"));
  await assert.rejects(filesystem.open(entry.ino, { access: "write" }), code("EACCES"));
  await entry.forget();
  assert.equal(await filesystem.seekEnd!(entry.ino, reader), 1n);
  assert.equal(await filesystem.seekEnd!(entry.ino, writer), 1n);
  await filesystem.setattr!(entry.ino, { size: 2n }, writer);
  assert.equal(await filesystem.seekEnd!(entry.ino, reader), 2n);
  assert.deepEqual(await filesystem.read(entry.ino, reader, 0n, 2), Uint8Array.of(1, 0));
  await filesystem.release(entry.ino, reader);
  await filesystem.release(entry.ino, writer);
});
