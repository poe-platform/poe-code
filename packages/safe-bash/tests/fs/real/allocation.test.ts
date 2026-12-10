import { statFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import * as native from "node:fs/promises";
import { join } from "node:path";
import test,{ type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { FsError } from "../../../src/contracts/index.js";

import { openRealFuseFileSystem } from "../../../src/fs/real/index.js";

async function fixture(context: TestContext) {
  const parent = fileURLToPath(new URL("./allocation-evidence/", import.meta.url));
  await native.mkdir(parent, { recursive: true });
  const temporary = await native.mkdtemp(join(parent, ".native-"));
  const root = await native.realpath(temporary);
  const filesystem = await openRealFuseFileSystem(root);
  context.after(async () => {
    await filesystem.destroy();
    await native.rm(temporary, { recursive: true, force: true });
    await assert.rejects(native.lstat(temporary), { code: "ENOENT" });
  });
  return { root, filesystem };
}

test("Real stat/lstat report native allocation for owned empty, dense, sparse, hardlink, directory and symlink entries", async (context) => {
  const { root, filesystem } = await fixture(context);
  await native.writeFile(join(root, "empty"), new Uint8Array(), { flag: "wx" });
  await native.writeFile(join(root, "dense"), randomBytes(64 * 1024), { flag: "wx" });
  const sparse = await native.open(join(root, "sparse"), "wx");
  try {
    await sparse.truncate(4 * 1024 * 1024);
  } finally { await sparse.close(); }
  const holeWritten = await native.open(join(root, "hole-written"), "wx");
  try {
    const written = await holeWritten.write(randomBytes(4096), 0, 4096, 4 * 1024 * 1024 - 4096);
    assert.equal(written.bytesWritten, 4096);
  } finally { await holeWritten.close(); }
  await native.link(join(root, "dense"), join(root, "hardlink"));
  await native.mkdir(join(root, "directory"));
  await native.symlink("dense", join(root, "symlink"));
  const observations = [];
  for (const name of ["empty", "dense", "sparse", "hole-written", "hardlink", "directory", "symlink"]) {
    for (const method of ["stat", "lstat"] as const) {
      const before = method === "stat" ? await native.stat(join(root, name), { bigint: true })
        : await native.lstat(join(root, name), { bigint: true });
      const actual = await statFusePath(filesystem, `/${name}`, { followFinal: method === "stat" });
      const after = method === "stat" ? await native.stat(join(root, name), { bigint: true })
        : await native.lstat(join(root, name), { bigint: true });
      assert.equal(after.ino, before.ino);
      assert.equal(after.blocks, before.blocks);
      assert.equal(actual.size, before.size);
      assert.equal(actual.ino, before.ino);
      assert.equal(actual.dev, before.dev);
      assert.equal(actual.mode, Number(before.mode));
      const supported = process.platform === "darwin" || process.platform === "linux";
      const bytes = before.blocks * 512n;
      if (supported && before.blocks >= 0n) {
        assert.equal(actual.allocatedBytes, bytes);
        assert.equal(Object.hasOwn(actual, "allocatedBytes"), true);
      } else {
        assert.equal(actual.allocatedBytes, undefined);
        assert.equal(Object.hasOwn(actual, "allocatedBytes"), false);
      }
      observations.push({ name, method, type: actual.type, size: actual.size,
        blocks: before.blocks.toString(), allocatedBytes: actual.allocatedBytes ?? null });
    }
  }
  assert.equal((await statFusePath(filesystem, "/symlink")).type, "file");
  assert.equal((await statFusePath(filesystem, "/symlink", { followFinal: false })).type, "symlink");
  assert.equal((await statFusePath(filesystem, "/dense")).allocatedBytes, (await statFusePath(filesystem, "/hardlink")).allocatedBytes);
  context.diagnostic(JSON.stringify({ node: process.version, platform: process.platform,
    arch: process.arch, uv: process.versions.uv, filesystemType: (await native.statfs(root)).type, observations }, (_key, value: unknown) => typeof value === "bigint" ? value.toString() : value));
});

test("Real stat/lstat retain typed missing-path errors rather than unknown-allocation successes", async (context) => {
  const { filesystem } = await fixture(context);
  for (const method of ["stat", "lstat"] as const) {
    await assert.rejects(statFusePath(filesystem, "/missing", { followFinal: method === "stat" }), (error: unknown) => {
      assert.ok(error instanceof FsError);
      assert.equal(error.code, "ENOENT");
      assert.equal(error.path, "/missing");
      assert.equal(error.syscall, undefined);
      return true;
    });
  }
});

test("Real stat/lstat preserve pre-aborted reasons including errno-shaped cancellation", async (context) => {
  const { root, filesystem } = await fixture(context);
  await native.writeFile(join(root, "file"), "unchanged", { flag: "wx" });
  for (const reason of [new Error("stop allocation observation"), Object.assign(new Error("abort"), { code: "ENOENT" })]) {
    for (const method of ["stat", "lstat"] as const) {
      await assert.rejects(statFusePath(filesystem, "/file", { followFinal: method === "stat", signal: AbortSignal.abort(reason) }), (error) => error === reason);
      await assert.rejects(statFusePath(filesystem, "/missing", { followFinal: method === "stat", signal: AbortSignal.abort(reason) }), (error) => error === reason);
    }
  }
  assert.equal(await native.readFile(join(root, "file"), "utf8"), "unchanged");
});
