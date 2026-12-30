import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory, readFuseFile, readlinkFusePath, statFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { fixture, run } from "./test-helpers.js";

for (const source of ["file", "dir", "alias"]) {
  for (const suffix of ["", "/", "///"]) test(`mv strips source slashes from ${source}${suffix}`, async t => {
    const fs = await fixture({ file: "data", "dir/child": "keep" });
    t.after(() => fs.destroy());
    await symlinkFusePath(fs, "dir", "/work/alias");
    const before = await statFusePath(fs, `/work/${source}`, { followFinal: false });
    const result = await run("mv", ["--strip-trailing-slashes", source + suffix, "new"], { fs });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
    const after = await statFusePath(fs, "/work/new", { followFinal: false });
    assert.equal(after.type, before.type);
    assert.equal(after.ino, before.ino);
    assert.equal(after.nlink, before.nlink);
    await assert.rejects(statFusePath(fs, `/work/${source}`, { followFinal: false }), { code: "ENOENT" });
    assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => Buffer.from(entry.name).toString()).sort(),
      ["file", "dir", "alias"].filter(name => name !== source).concat("new").sort());
    assert.equal(Buffer.from(await readFuseFile(fs, source === "file" ? "/work/new" : "/work/file")).toString(), "data");
    assert.equal(Buffer.from(await readFuseFile(fs, source === "dir" ? "/work/new/child" : "/work/dir/child")).toString(), "keep");
    assert.equal(await readlinkFusePath(fs, source === "alias" ? "/work/new" : "/work/alias"), "dir");
  });
}

for (const source of ["dir", "alias"]) test(`mv preserves no-option behavior for ${source}/`, async t => {
  const fs = await fixture({ "dir/child": "keep" });
  t.after(() => fs.destroy());
  await symlinkFusePath(fs, "dir", "/work/alias");
  const result = await run("mv", [source + "/", "new"], { fs });
  assert.equal(result.exitCode, source === "dir" ? 0 : 1);
  assert.equal(Boolean(result.stderr), source === "alias");
  assert.equal(await readlinkFusePath(fs, "/work/alias"), "dir");
  assert.equal(Buffer.from(await readFuseFile(fs, source === "dir" ? "/work/new/child" : "/work/dir/child")).toString(), "keep");
  await assert.rejects(statFusePath(fs, source === "dir" ? "/work/dir" : "/work/new"), { code: "ENOENT" });
});

for (const flags of [[], ["-T"]]) test(`mv preserves destination slashes ${flags.join(" ")}`, async t => {
  const fs = await fixture({ file: "data" });
  t.after(() => fs.destroy());
  const result = await run("mv", ["--strip-trailing-slashes", ...flags, "file///", "new/"], { fs });
  assert.equal(result.exitCode, 1);
  assert.notEqual(result.stderr, "");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/file")).toString(), "data");
  await assert.rejects(statFusePath(fs, "/work/new"), { code: "ENOENT" });
});

for (const target of [["dest/"], ["-t", "dest/"]]) test(`mv strips multiple sources with target ${target.join(" ")}`, async t => {
  const fs = await fixture({ file: "data", "dir/child": "keep", "dest/existing": "sentinel" });
  t.after(() => fs.destroy());
  await symlinkFusePath(fs, "../dir", "/work/alias");
  const result = await run("mv", ["--strip-trailing-slashes", "file///", "alias/", ...target], { fs });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/dest/file")).toString(), "data");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/dest/existing")).toString(), "sentinel");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/dir/child")).toString(), "keep");
  assert.equal(await readlinkFusePath(fs, "/work/dest/alias"), "../dir");
});
