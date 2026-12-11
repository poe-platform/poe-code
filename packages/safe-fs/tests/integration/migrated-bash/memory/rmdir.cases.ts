import { mkdirFusePath, writeFuseFile, symlinkFusePath, readFuseFile, readlinkFusePath, statFusePath, rmdirFusePath, removeFusePath, setattrFusePath } from '../../../../src/runtime-core.js';
import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "../../../../src/contracts/errors.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";

const bytes = new TextEncoder().encode("preserved child");

test("memory rmdir removes only empty directories without consulting rm or readdir", async () => {
  const filesystem = createMemoryFuseFileSystem();
  filesystem.removeRecursive = async () => { assert.fail("recursive removal fallback"); };
  filesystem.readdir = async () => { assert.fail("yielding emptiness probe"); };
  await mkdirFusePath(filesystem, "/empty");
  await rmdirFusePath(filesystem, "/empty/");
  await assert.rejects(statFusePath(filesystem, "/empty"), { code: "ENOENT" });
});

for (const [path, code] of [["/missing", "ENOENT"], ["/file", "ENOTDIR"], ["/link", "ENOTDIR"],
  ["/link/", "ENOTDIR"], ["/tree", "ENOTEMPTY"], ["/", "EBUSY"], ["/empty/.", "EINVAL"]] as const) {
  test(`memory rmdir ${path} reports ${code} with its exact operand`, async () => {
    const filesystem = createMemoryFuseFileSystem();
    await mkdirFusePath(filesystem, "/empty");
    await mkdirFusePath(filesystem, "/tree/deep", { recursive: true });
    await writeFuseFile(filesystem, "/tree/deep/child", bytes);
    await writeFuseFile(filesystem, "/file", bytes);
    await symlinkFusePath(filesystem, "/empty", "/link");
    await assert.rejects(rmdirFusePath(filesystem, path), (error: unknown) => {
      assert.ok(error instanceof FsError);
      assert.equal(error.code, code);
      assert.equal(error.syscall, "rmdir");
      assert.equal(error.path, path);
      return true;
    });
    assert.deepEqual(await readFuseFile(filesystem, "/tree/deep/child"), bytes);
    assert.deepEqual(await readFuseFile(filesystem, "/file"), bytes);
    assert.equal(await readlinkFusePath(filesystem, "/link"), "/empty");
    assert.equal((await statFusePath(filesystem, "/empty")).type, "directory");
  });
}

test("memory rmdir and child creation cannot interleave emptiness check and deletion", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await mkdirFusePath(filesystem, "/empty");
  const removing = rmdirFusePath(filesystem, "/empty");
  const adding = writeFuseFile(filesystem, "/empty/child", bytes);
  const [removed, added] = await Promise.allSettled([removing, adding]);
  if (removed.status === "fulfilled") {
    assert.equal(added.status, "rejected");
    if (added.status === "rejected") assert.equal(added.reason.code, "ENOENT");
  } else {
    assert.equal(removed.reason.code, "ENOTEMPTY");
    assert.equal(added.status, "fulfilled");
    assert.deepEqual(await readFuseFile(filesystem, "/empty/child"), bytes);
    await removeFusePath(filesystem, "/empty", { recursive: true });
  }
  await mkdirFusePath(filesystem, "/empty");
  await writeFuseFile(filesystem, "/empty/child", bytes);
  await assert.rejects(rmdirFusePath(filesystem, "/empty"), { code: "ENOTEMPTY" });
  assert.deepEqual(await readFuseFile(filesystem, "/empty/child"), bytes);
});

test("memory rmdir preserves directories on cancellation and parent permission denial", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await mkdirFusePath(filesystem, "/parent/empty", { recursive: true });
  const controller = new AbortController();
  const reason = new Error("cancel directory removal");
  controller.abort(reason);
  await assert.rejects(rmdirFusePath(filesystem, "/parent/empty", { signal: controller.signal }), (error) => error === reason);
  await setattrFusePath(filesystem, "/parent", { mode: 0o500 });
  await assert.rejects(rmdirFusePath(filesystem, "/parent/empty"), { code: "EACCES" });
  assert.equal((await statFusePath(filesystem, "/parent/empty")).type, "directory");
});

test("memory rm semantics remain unchanged for an empty directory", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await mkdirFusePath(filesystem, "/empty");
  await assert.rejects(removeFusePath(filesystem, "/empty"), { code: "EISDIR" });
  await removeFusePath(filesystem, "/empty", { recursive: true });
});
