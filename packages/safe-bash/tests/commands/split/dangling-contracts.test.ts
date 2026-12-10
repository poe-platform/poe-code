import { linkFusePath, mkdirFusePath, readFuseFile, readlinkFusePath, renameFusePath, statFusePath, symlinkFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { FsError } from "../../../src/contracts/index.js";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";

import { openRealFuseFileSystem } from "../../../src/fs/real/index.js";
import { chunks, run, wrapped } from "./helpers.js";

async function text(fs: FuseFileSystem, path: string): Promise<string> {
  return Buffer.from(await readFuseFile(fs, path)).toString();
}

for (const backend of ["memory", "explicit-root-real"]) {
  async function withFs(action: (fs: FuseFileSystem) => Promise<void>): Promise<void> {
    const root = backend === "explicit-root-real" ? await mkdtemp(fileURLToPath(new URL(".native-dangling-contract-", import.meta.url))) : undefined;
    const fs = root ? await openRealFuseFileSystem(root) : createMemoryFuseFileSystem();
    try { await action(fs); }
    finally { if (root) { await fs.destroy(); await rm(root, { recursive: true }); } }
  }

  test(`${backend}: dangling stdin uses exclusive resolved target`, async () => withFs(async fs => {
    await symlinkFusePath(fs, "target", "/xaa");
    const writes: unknown[] = [];
    const observed = wrapped(fs, {
      async create(...args) {
        writes.push([Buffer.from(args[1]).toString(), args[2]?.flag]);
        return fs.create!(...args);
      },
    });
    const result = await run(["-b2"], "abc", {}, { fs: observed });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(writes, [["target", "wx"], ["xab", "wx"]]);
    assert.equal(await readlinkFusePath(fs, "/xaa"), "target");
    assert.equal(await text(fs, "/target"), "ab");
    assert.equal(await text(fs, "/xab"), "c");
  }));

  test(`${backend}: target insertion at exclusive write preserves raced data and aliases`, async () => {
    for (const insertion of ["file", "symlink", "hardlink"]) await withFs(async fs => {
      await writeFuseFile(fs, "/input", Buffer.from("abcdef"));
      await symlinkFusePath(fs, "target", "/xaa");
      const racing = wrapped(fs, { async create(parent, name, options) {
        const path = `/${Buffer.from(name).toString()}`;
        assert.equal(path, "/target");
        assert.equal(options?.flag, "wx");
        if (insertion === "file") await writeFuseFile(fs, path, Buffer.from("RACED"));
        else if (insertion === "symlink") await symlinkFusePath(fs, "input", path);
        else await linkFusePath(fs, "/input", path);
        return fs.create!(parent, name, options);
      } });
      const result = await run(["-b2", "input"], "", {}, { fs: racing });
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /file already exists/);
      assert.equal(await text(fs, "/input"), "abcdef");
      assert.equal(await text(fs, "/target"), insertion === "file" ? "RACED" : "abcdef");
      assert.equal(await readlinkFusePath(fs, "/xaa"), "target");
      if (insertion === "symlink") assert.equal(await readlinkFusePath(fs, "/target"), "input");
      await assert.rejects(statFusePath(fs, "/xab", {followFinal:false}), { code: "ENOENT" });
    });
  });

  test(`${backend}: alias inserted during target resolution is checked before input acquisition`, async () => withFs(async fs => {
    await writeFuseFile(fs, "/input", Buffer.from("abcdef"));
    await symlinkFusePath(fs, "target", "/xaa");
    let read = false;
    const racing = wrapped(fs, {
      async readlink(ino, options) {
        const target = await fs.readlink!(ino, options);
        await linkFusePath(fs, "/input", "/target");
        return target;
      },
      async read() { read = true; throw new Error("input must not be acquired"); },
    });
    const result = await run(["-b2", "input"], "", {}, { fs: racing });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /would overwrite input/);
    assert.equal(read, false);
    assert.equal(await text(fs, "/input"), "abcdef");
  }));

  test(`${backend}: subsequent link to newly created target cannot erase earlier output`, async () => withFs(async fs => {
    await symlinkFusePath(fs, "target", "/xaa");
    await symlinkFusePath(fs, "target", "/xab");
    const result = await run(["-b2"], "abcdef", {}, { fs });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /aliases an earlier output/);
    assert.equal(await text(fs, "/target"), "ab");
    assert.equal(await readlinkFusePath(fs, "/xaa"), "target");
    assert.equal(await readlinkFusePath(fs, "/xab"), "target");
  }));

  test(`${backend}: parent replacement cannot redirect a dangling output`, async () => withFs(async fs => {
    await mkdirFusePath(fs, "/directory");
    await symlinkFusePath(fs, "directory/target", "/xaa");
    const observed = wrapped(fs, { async create(...args) {
      await renameFusePath(fs, "/directory", "/retained-directory");
      await mkdirFusePath(fs, "/directory");
      await writeFuseFile(fs, "/directory/target", Buffer.from("FOREIGN"));
      return fs.create!(...args);
    } });
    const result = await run(["-b3"], "abc", {}, { fs: observed });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(await text(fs, "/retained-directory/target"), "abc");
    assert.equal(await text(fs, "/directory/target"), "FOREIGN");
  }));

  test(`${backend}: dangling current output retains partial bytes after budget failure`, async () => withFs(async fs => {
    await symlinkFusePath(fs, "first", "/xaa");
    await symlinkFusePath(fs, "second", "/xab");
    const result = await run(["-b3"], chunks(Buffer.from("abcdefghi"), 1), { limits: { maxOutputBytes: 5 } }, { fs });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /output limit/);
    assert.equal(await text(fs, "/first"), "abc");
    assert.equal(await text(fs, "/second"), "de");
    assert.equal(await readlinkFusePath(fs, "/xaa"), "first");
    assert.equal(await readlinkFusePath(fs, "/xab"), "second");
    await assert.rejects(statFusePath(fs, "/xac", {followFinal:false}), { code: "ENOENT" });
  }));

  test(`${backend}: cancellation during resolved target write preserves completed and partial bytes`, async () => withFs(async fs => {
    await symlinkFusePath(fs, "first", "/xaa");
    await symlinkFusePath(fs, "second", "/xab");
    const controller = new AbortController();
    const reason = new FsError("ENOENT", { message: "exact external cancellation" });
    let second: import("@poe-code/safe-fs/runtime-core").FuseInode | undefined;
    const interrupted = wrapped(fs, {
      async create(...args) {
        const entry = await fs.create!(...args);
        if (Buffer.from(args[1]).toString() === "second") second = entry.ino;
        return entry;
      },
      async write(ino, fh, position, bytes, options) {
        if (ino !== second) return fs.write!(ino, fh, position, bytes, options);
        await fs.write!(ino, fh, position, bytes.subarray(0, 1), options);
        controller.abort(reason);
        throw reason;
      },
    });
    await assert.rejects(run(["-b3"], "abcdefghi", {}, { fs: interrupted, signal: controller.signal }), error => error === reason);
    assert.equal(await text(fs, "/first"), "abc");
    assert.equal(await text(fs, "/second"), "d");
    assert.equal(await readlinkFusePath(fs, "/xab"), "second");
    await assert.rejects(statFusePath(fs, "/xac", {followFinal:false}), { code: "ENOENT" });
  }));
}

test("dangling resolution propagates readlink errors without creation", async () => {
  for (const code of ["EACCES", "EIO", "ENOENT", "ENOTSUP"] as const) {
    const fs = createMemoryFuseFileSystem();
    await symlinkFusePath(fs, "target", "/xaa");
    let writes = 0;
    const observed = wrapped(fs, {
      async readlink() { throw new FsError(code, { path: "/authority", syscall: "readlink" }); },
      async create() { writes++; throw new Error("must not write"); },
    });
    const result = await run(["-b2"], "abc", {}, { fs: observed });
    assert.equal(result.exitCode, 1);
    assert.equal(writes, 0);
    assert.equal(await readlinkFusePath(fs, "/xaa"), "target");
    await assert.rejects(statFusePath(fs, "/target", {followFinal:false}), { code: "ENOENT" });
  }
});

test("existing symlink targets use opaque inodes independently of display metadata", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from("abc"));
  await writeFuseFile(fs, "/target", Buffer.from("OLD"));
  await symlinkFusePath(fs, "target", "/xaa");
  const observed = wrapped(fs, { async lookup(...args) {
    const entry = await fs.lookup(...args);
    return { ...entry, attr: { ...entry.attr, ino: 1n } };
  } });
  const existing = await run(["-b3", "input"], "", {}, { fs: observed });
  assert.equal(existing.exitCode, 0, existing.stderr);
  assert.equal(await text(fs, "/target"), "abc");
  await symlinkFusePath(fs, "new", "/yaa");
  const missing = await run(["-b3", "input", "y"], "", {}, { fs: observed });
  assert.equal(missing.exitCode, 0, missing.stderr);
  assert.equal(await text(fs, "/new"), "abc");
});

test("blocked dangling resolution drains before reporting exact cancellation", async () => {
  const fs = createMemoryFuseFileSystem();
  await symlinkFusePath(fs, "target", "/xaa");
  const controller = new AbortController();
  const reason = new FsError("ENOENT", { message: "cancel is not missing target" });
  let entered!: () => void;
  let rejectHost!: (error: unknown) => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const observed = wrapped(fs, { readlink(_ino, options) {
    assert.ok(options?.signal);
    entered();
    return new Promise<Uint8Array>((_resolve, reject) => { rejectHost = reject; });
  } });
  const operation = run(["-b2"], "abc", {}, { fs: observed, signal: controller.signal });
  let settled = false;
  void operation.then(() => { settled = true; }, () => { settled = true; });
  await started;
  controller.abort(reason);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false);
  rejectHost(new Error("late resolution failure"));
  await assert.rejects(operation, error => error === reason);
  assert.equal(await readlinkFusePath(fs, "/xaa"), "target");
  await assert.rejects(statFusePath(fs, "/target", {followFinal:false}), { code: "ENOENT" });
});
