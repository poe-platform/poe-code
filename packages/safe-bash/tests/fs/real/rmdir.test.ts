import { mkdirFusePath, readFuseFile, readlinkFusePath, removeFusePath, rmdirFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { promises as host } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { bytes, errno, fixture } from "./helpers.js";

test("real rmdir removes empty directories and preserves rm semantics", async (context) => {
  const { filesystem } = await fixture(context);
  await mkdirFusePath(filesystem, "/empty");
  await assert.rejects(removeFusePath(filesystem, "/empty"), errno("EISDIR"));
  await rmdirFusePath(filesystem, "/empty/");
  await assert.rejects(statFusePath(filesystem, "/empty"), errno("ENOENT"));
});

for (const [path, code] of [["/missing", "ENOENT"], ["/file", "ENOTDIR"], ["/link", "ENOTDIR"],
  ["/link/", "ENOTDIR"], ["/tree", "ENOTEMPTY"], ["/", "EBUSY"], ["/empty/.", "EINVAL"]] as const) {
  test(`real rmdir ${path} reports ${code} with its exact virtual operand`, async (context) => {
    const { filesystem } = await fixture(context);
    await mkdirFusePath(filesystem, "/empty");
    await mkdirFusePath(filesystem, "/tree/deep", { recursive: true });
    await writeFuseFile(filesystem, "/tree/deep/child", bytes("preserved"));
    await writeFuseFile(filesystem, "/file", bytes("preserved"));
    await symlinkFusePath(filesystem, "/empty", "/link");
    await assert.rejects(rmdirFusePath(filesystem, path), errno(code, path, "rmdir"));
    assert.deepEqual(await readFuseFile(filesystem, "/tree/deep/child"), bytes("preserved"));
    assert.deepEqual(await readFuseFile(filesystem, "/file"), bytes("preserved"));
    assert.equal(await readlinkFusePath(filesystem, "/link"), "/empty");
  });
}

test("real rmdir preserves a child inserted immediately before the native deletion", async (context) => {
  const { filesystem, root } = await fixture(context);
  await mkdirFusePath(filesystem, "/empty");
  const nativeRmdir = filesystem.rmdir!;
  let calls = 0;
  filesystem.rmdir = context.mock.fn(async (parent, name, options) => {
    calls++;
    assert.equal(parent, filesystem.root);
    assert.equal(Buffer.from(name).toString(), "empty");
    await host.writeFile(join(root, "empty", "child"), bytes("raced child"));
    return nativeRmdir(parent, name, options);
  });
  await assert.rejects(rmdirFusePath(filesystem, "/empty"), errno("ENOTEMPTY", "/empty", "rmdir"));
  assert.equal(calls, 1);
  assert.deepEqual(await readFuseFile(filesystem, "/empty/child"), bytes("raced child"));
});

test("real rmdir preserves a directory replaced with a symlink just before native deletion", async (context) => {
  const { filesystem, root } = await fixture(context);
  await mkdirFusePath(filesystem, "/empty");
  await mkdirFusePath(filesystem, "/safe");
  await writeFuseFile(filesystem, "/safe/child", bytes("safe child"));
  const nativeRmdir = filesystem.rmdir!;
  filesystem.rmdir = context.mock.fn(async (parent, name, options) => {
    await host.rmdir(join(root, "empty"));
    await host.symlink(join(root, "safe"), join(root, "empty"));
    return nativeRmdir(parent, name, options);
  });
  await assert.rejects(rmdirFusePath(filesystem, "/empty"), errno("ENOTDIR", "/empty", "rmdir"));
  assert.deepEqual(await readFuseFile(filesystem, "/safe/child"), bytes("safe child"));
  assert.equal((await statFusePath(filesystem, "/empty", { followFinal: false })).type, "symlink");
});

test("real rmdir observes pre-aborted cancellation without removing its directory", async (context) => {
  const { filesystem } = await fixture(context);
  await mkdirFusePath(filesystem, "/empty");
  const reason = new Error("cancel directory removal");
  const controller = new AbortController();
  controller.abort(reason);
  await assert.rejects(rmdirFusePath(filesystem, "/empty", { signal: controller.signal }), (error) => error === reason);
  assert.equal((await statFusePath(filesystem, "/empty")).type, "directory");
});
