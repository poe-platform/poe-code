import { readFuseDirectory, readFuseFile, setattrFusePath, statFusePath, symlinkFusePath, type FuseFileSystem } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "../../src/contracts/index.js";

import { fixture, run } from "./helpers.js";

for (const option of ["-h", "--no-dereference"]) {
  test(`touch ${option} accepts ordinary files and preserves selected timestamps`, async () => {
    const fs = await fixture({ source: "keep", reference: "reference" });
    await setattrFusePath(fs, "/work/source", {atimeNs:BigInt(100)*1000000n,mtimeNs:BigInt(200)*1000000n});
    await setattrFusePath(fs, "/work/reference", {atimeNs:BigInt(123)*1000000n,mtimeNs:BigInt(456)*1000000n});
    const result = await run("touch", [option, "-m", "-r", "reference", "source", "created"], { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal((await run("touch", [option, "plain"], { fs })).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/work/plain"), new Uint8Array());
    const source = await statFusePath(fs, "/work/source");
    assert.equal(source.atimeNs, 100n * 1_000_000n);
    assert.equal(source.mtimeNs, 456n * 1_000_000n);
    assert.equal((await statFusePath(fs, "/work/created")).mtimeNs, 456n * 1_000_000n);
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/source")).toString(), "keep");
    assert.equal((await run("touch", [option, "-c", "missing"], { fs })).exitCode, 0);
    await assert.rejects(statFusePath(fs, "/work/missing"), { code: "ENOENT" });
  });

  test(`touch ${option} refuses unsupported symlink timestamps without following the link`, async () => {
    const fs = await fixture({ source: "keep" });
    await setattrFusePath(fs, "/work/source", {atimeNs:BigInt(100)*1000000n,mtimeNs:BigInt(200)*1000000n});
    await symlinkFusePath(fs, "source", "/work/link");
    await symlinkFusePath(fs, "missing", "/work/dangling");
    for (const name of ["link", "dangling"]) {
      const result = await run("touch", [option, "created", name], { fs });
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /ENOTSUP/u);
    }
    assert.equal((await statFusePath(fs, "/work/source")).mtimeNs, 200n * 1_000_000n);
    await assert.rejects(statFusePath(fs, "/work/created"), { code: "ENOENT" });
    await assert.rejects(statFusePath(fs, "/work/missing"), { code: "ENOENT" });
  });

  test(`touch ${option} reads reference symlink metadata`, async () => {
    const fs = await fixture({ source: "keep" });
    await setattrFusePath(fs, "/work/source", {atimeNs:BigInt(100)*1000000n,mtimeNs:BigInt(200)*1000000n});
    await symlinkFusePath(fs, "source", "/work/reference");
    const reference = await statFusePath(fs, "/work/reference", {followFinal:false});
    const result = await run("touch", [option, "-r", "reference", "created"], { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    const created = await statFusePath(fs, "/work/created");
    assert.equal(created.atimeNs, reference.atimeNs);
    assert.equal(created.mtimeNs, reference.mtimeNs);
  });
}

function withoutTimestamps(backing: FuseFileSystem, present: boolean) {
  let calls = 0;
  const fs = { ...backing };
  delete fs.setattr;
  if (present) fs.setattr = async () => { calls++; throw new FsError("ENOTSUP", { syscall: "setattr" }); };
  return { fs, calls: () => calls };
}

for (const present of [false, true]) {
  test(`plain new-file touch needs no timestamp mutation, optional method present=${present}`, async () => {
    const backing = await fixture();
    const observed = withoutTimestamps(backing, present);
    for (const [index, flags] of [[], ["-a"], ["-m"], ["-am"]].entries()) {
      const name = `created-${index}`;
      const result = await run("touch", [...flags, name], { fs: observed.fs });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(await readFuseFile(backing, `/work/${name}`), new Uint8Array());
    }
    assert.equal(observed.calls(), 0);
  });

  test(`existing touch still requires timestamp support, optional method present=${present}`, async () => {
    const backing = await fixture({ existing: "keep" });
    await setattrFusePath(backing, "/work/existing", {atimeNs:BigInt(100)*1000000n,mtimeNs:BigInt(200)*1000000n});
    const observed = withoutTimestamps(backing, present);
    const before = await statFusePath(backing, "/work/existing");
    const result = await run("touch", ["existing"], { fs: observed.fs });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /ENOTSUP/u);
    const after = await statFusePath(backing, "/work/existing");
    assert.equal(after.atimeNs, before.atimeNs);
    assert.equal(after.mtimeNs, before.mtimeNs);
    assert.equal(Buffer.from(await readFuseFile(backing, "/work/existing")).toString(), "keep");
    assert.equal(observed.calls(), present ? 1 : 0);
  });
}

test("reference timestamps remain explicit, including new-file creation", async () => {
  const fs = await fixture({ reference: "reference" });
  await setattrFusePath(fs, "/work/reference", {atimeNs:BigInt(123)*1000000n,mtimeNs:BigInt(456)*1000000n});
  const result = await run("touch", ["-r", "reference", "created"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  const stat = await statFusePath(fs, "/work/created");
  assert.equal(stat.atimeNs, 123n * 1_000_000n);
  assert.equal(stat.mtimeNs, 456n * 1_000_000n);
});

test("absent reference-time operation fails before creating a partial target", async () => {
  const backing = await fixture({ reference: "reference" });
  const observed = withoutTimestamps(backing, false);
  const result = await run("touch", ["-r", "reference", "created"], { fs: observed.fs });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /ENOTSUP/u);
  await assert.rejects(statFusePath(backing, "/work/created"), { code: "ENOENT" });
});

test("no-create and cancelled touch leave the namespace unchanged", async () => {
  const backing = await fixture();
  const observed = withoutTimestamps(backing, true);
  assert.equal((await run("touch", ["-c", "missing"], { fs: observed.fs })).exitCode, 0);
  const controller = new AbortController();
  const reason = new Error("cancel touch");
  controller.abort(reason);
  await assert.rejects(run("touch", ["cancelled"], { fs: observed.fs, signal: controller.signal }), error => error === reason);
  assert.deepEqual(await readFuseDirectory(backing, "/work"), []);
  assert.equal(observed.calls(), 0);
});
