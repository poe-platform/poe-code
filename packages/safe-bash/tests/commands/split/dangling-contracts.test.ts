import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { FsError } from "../../../src/contracts/index.js";
import type { FileSystem } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFileSystem } from "../../../src/fs/memory/index.js";
import { openRealFuseFileSystem } from "@poe-code/safe-fs/node";
import { createRealFileSystem } from "../../../src/fs/real/index.js";
import { chunks, run, wrapped } from "./helpers.js";

async function text(fs: FileSystem, path: string): Promise<string> {
  return Buffer.from(await fs.readFile(path)).toString();
}

for (const backend of ["memory", "explicit-root-real"]) {
  async function withFs(action: (fs: FileSystem) => Promise<void>): Promise<void> {
    const root = backend === "explicit-root-real" ? await mkdtemp(fileURLToPath(new URL(".native-dangling-contract-", import.meta.url))) : undefined;
    const fs = root ? wrapped(await createRealFileSystem({ root }), await openRealFuseFileSystem(root)) : createMemoryFileSystem();
    try { await action(fs); }
    finally { if (root) { await fs.fuse!.destroy(); await rm(root, { recursive: true }); } }
  }

  test(`${backend}: dangling stdin uses exclusive resolved target`, async () => withFs(async fs => {
    await fs.symlink!("target", "/xaa");
    const writes: unknown[] = [];
    const observed = wrapped(fs, {
      async create(...args) {
        writes.push([Buffer.from(args[1]).toString(), args[2]?.flag]);
        return fs.fuse!.create!(...args);
      },
    });
    const result = await run(["-b2"], "abc", {}, { fs: observed });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(writes, [["target", "wx"], ["xab", "wx"]]);
    assert.equal(await fs.readlink!("/xaa"), "target");
    assert.equal(await text(fs, "/target"), "ab");
    assert.equal(await text(fs, "/xab"), "c");
  }));

  test(`${backend}: target insertion at exclusive write preserves raced data and aliases`, async () => {
    for (const insertion of ["file", "symlink", "hardlink"]) await withFs(async fs => {
      await fs.writeFile("/input", Buffer.from("abcdef"));
      await fs.symlink!("target", "/xaa");
      const racing = wrapped(fs, { async create(parent, name, options) {
        const path = `/${Buffer.from(name).toString()}`;
        assert.equal(path, "/target");
        assert.equal(options?.flag, "wx");
        if (insertion === "file") await fs.writeFile(path, Buffer.from("RACED"));
        else if (insertion === "symlink") await fs.symlink!("input", path);
        else await fs.link!("/input", path);
        return fs.fuse!.create!(parent, name, options);
      } });
      const result = await run(["-b2", "input"], "", {}, { fs: racing });
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /file already exists/);
      assert.equal(await text(fs, "/input"), "abcdef");
      assert.equal(await text(fs, "/target"), insertion === "file" ? "RACED" : "abcdef");
      assert.equal(await fs.readlink!("/xaa"), "target");
      if (insertion === "symlink") assert.equal(await fs.readlink!("/target"), "input");
      await assert.rejects(fs.lstat("/xab"), { code: "ENOENT" });
    });
  });

  test(`${backend}: alias inserted during target resolution is checked before input acquisition`, async () => withFs(async fs => {
    await fs.writeFile("/input", Buffer.from("abcdef"));
    await fs.symlink!("target", "/xaa");
    let read = false;
    const racing = wrapped(fs, {
      async readlink(ino, options) {
        const target = await fs.fuse!.readlink(ino, options);
        await fs.link!("/input", "/target");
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
    await fs.symlink!("target", "/xaa");
    await fs.symlink!("target", "/xab");
    const result = await run(["-b2"], "abcdef", {}, { fs });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /aliases an earlier output/);
    assert.equal(await text(fs, "/target"), "ab");
    assert.equal(await fs.readlink!("/xaa"), "target");
    assert.equal(await fs.readlink!("/xab"), "target");
  }));

  test(`${backend}: parent replacement cannot redirect a dangling output`, async () => withFs(async fs => {
    await fs.mkdir("/directory");
    await fs.symlink!("directory/target", "/xaa");
    const observed = wrapped(fs, { async create(...args) {
      await fs.rename("/directory", "/retained-directory");
      await fs.mkdir("/directory");
      await fs.writeFile("/directory/target", Buffer.from("FOREIGN"));
      return fs.fuse!.create!(...args);
    } });
    const result = await run(["-b3"], "abc", {}, { fs: observed });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(await text(fs, "/retained-directory/target"), "abc");
    assert.equal(await text(fs, "/directory/target"), "FOREIGN");
  }));

  test(`${backend}: dangling current output retains partial bytes after budget failure`, async () => withFs(async fs => {
    await fs.symlink!("first", "/xaa");
    await fs.symlink!("second", "/xab");
    const result = await run(["-b3"], chunks(Buffer.from("abcdefghi"), 1), { limits: { maxOutputBytes: 5 } }, { fs });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /output limit/);
    assert.equal(await text(fs, "/first"), "abc");
    assert.equal(await text(fs, "/second"), "de");
    assert.equal(await fs.readlink!("/xaa"), "first");
    assert.equal(await fs.readlink!("/xab"), "second");
    await assert.rejects(fs.lstat("/xac"), { code: "ENOENT" });
  }));

  test(`${backend}: cancellation during resolved target write preserves completed and partial bytes`, async () => withFs(async fs => {
    await fs.symlink!("first", "/xaa");
    await fs.symlink!("second", "/xab");
    const controller = new AbortController();
    const reason = new FsError("ENOENT", { message: "exact external cancellation" });
    let second: import("@poe-code/safe-fs/runtime-core").FuseInode | undefined;
    const interrupted = wrapped(fs, {
      async create(...args) {
        const entry = await fs.fuse!.create!(...args);
        if (Buffer.from(args[1]).toString() === "second") second = entry.ino;
        return entry;
      },
      async write(ino, fh, position, bytes, options) {
        if (ino !== second) return fs.fuse!.write!(ino, fh, position, bytes, options);
        await fs.fuse!.write!(ino, fh, position, bytes.subarray(0, 1), options);
        controller.abort(reason);
        throw reason;
      },
    });
    await assert.rejects(run(["-b3"], "abcdefghi", {}, { fs: interrupted, signal: controller.signal }), error => error === reason);
    assert.equal(await text(fs, "/first"), "abc");
    assert.equal(await text(fs, "/second"), "d");
    assert.equal(await fs.readlink!("/xab"), "second");
    await assert.rejects(fs.lstat("/xac"), { code: "ENOENT" });
  }));
}

test("dangling resolution propagates readlink errors without creation", async () => {
  for (const code of ["EACCES", "EIO", "ENOENT", "ENOTSUP"] as const) {
    const fs = createMemoryFileSystem();
    await fs.symlink("target", "/xaa");
    let writes = 0;
    const observed = wrapped(fs, {
      async readlink() { throw new FsError(code, { path: "/authority", syscall: "readlink" }); },
      async create() { writes++; throw new Error("must not write"); },
    });
    const result = await run(["-b2"], "abc", {}, { fs: observed });
    assert.equal(result.exitCode, 1);
    assert.equal(writes, 0);
    assert.equal(await fs.readlink("/xaa"), "target");
    await assert.rejects(fs.lstat("/target"), { code: "ENOENT" });
  }
});

test("existing symlink targets use opaque inodes independently of display metadata", async () => {
  const fs = createMemoryFileSystem();
  await fs.writeFile("/input", Buffer.from("abc"));
  await fs.writeFile("/target", Buffer.from("OLD"));
  await fs.symlink("target", "/xaa");
  const observed = wrapped(fs, { async lookup(...args) {
    const entry = await fs.fuse!.lookup(...args);
    return { ...entry, attr: { ...entry.attr, ino: 1n } };
  } });
  const existing = await run(["-b3", "input"], "", {}, { fs: observed });
  assert.equal(existing.exitCode, 0, existing.stderr);
  assert.equal(await text(fs, "/target"), "abc");
  await fs.symlink("new", "/yaa");
  const missing = await run(["-b3", "input", "y"], "", {}, { fs: observed });
  assert.equal(missing.exitCode, 0, missing.stderr);
  assert.equal(await text(fs, "/new"), "abc");
});

test("blocked dangling resolution drains before reporting exact cancellation", async () => {
  const fs = createMemoryFileSystem();
  await fs.symlink("target", "/xaa");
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
  assert.equal(await fs.readlink("/xaa"), "target");
  await assert.rejects(fs.lstat("/target"), { code: "ENOENT" });
});
