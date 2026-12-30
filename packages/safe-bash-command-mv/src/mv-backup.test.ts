import { readFuseDirectory, readFuseFile, readlinkFusePath, statFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { fixture, run } from "./test-helpers.js";
import { FsError } from "safe-bash-contracts";

for (const [args, backup] of [
  [["--backup=numbered"], "output.~1~"],
  [["-b", "--suffix=.saved"], "output.saved"],
  [["-b", "-S", ".audit"], "output.audit"],
  [["--backup"], "output~"],
] as const) {
  test(`mv ${args.join(" ")} preserves overwritten bytes`, async () => {
    const fs = await fixture({ input: "new\n", output: "old\n" });
    const result = await run("mv", [...args, "input", "output"], { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/output")).toString(), "new\n");
    assert.equal(Buffer.from(await readFuseFile(fs, `/work/${backup}`)).toString(), "old\n");
    await assert.rejects(statFusePath(fs, "/work/input", {followFinal:false}), { code: "ENOENT" });
  });
}

test("mv existing backups increment the largest numbered suffix", async () => {
  const fs = await fixture({ input: "new", output: "old", "output.~2~": "previous", "output.~10~": "latest" });
  const result = await run("mv", ["--backup=existing", "input", "output"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/output.~11~")).toString(), "old");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/output.~10~")).toString(), "latest");
});

test("mv backup rejects same-file moves without changing files", async () => {
  const fs = await fixture({ input: "kept" });
  const result = await run("mv", ["-b", "input", "input"], { fs });
  assert.equal(result.exitCode, 1);
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/input")).toString(), "kept");
  await assert.rejects(statFusePath(fs, "/work/input~", {followFinal:false}), { code: "ENOENT" });
});

test("mv backup leaves destinations intact when the source is missing", async () => {
  const fs = await fixture({ output: "kept" });
  assert.equal((await run("mv", ["-b", "input", "output"], { fs })).exitCode, 1);
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/output")).toString(), "kept");
  await assert.rejects(statFusePath(fs, "/work/output~", {followFinal:false}), { code: "ENOENT" });
});

test("mv rejects combining backups with no-clobber", async () => {
  const fs = await fixture({ input: "new", output: "old" });
  assert.equal((await run("mv", ["-bn", "input", "output"], { fs })).exitCode, 1);
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/output")).toString(), "old");
});

for (const args of [["--backup=none"], ["--backup=none", "--suffix=.saved"]]) {
  test(`mv ${args.join(" ")} does not enable backups`, async () => {
    const fs = await fixture({ input: "new", output: "old" });
    assert.equal((await run("mv", [...args, "input", "output"], { fs })).exitCode, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => Buffer.from(entry.name).toString()), ["output"]);
  });
}

test("mv honors backup environment settings", async () => {
  const fs = await fixture({ input: "new", output: "old" });
  const result = await run("mv", ["-b", "input", "output"], { fs, env: { VERSION_CONTROL: "simple", SIMPLE_BACKUP_SUFFIX: ".env" } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/output.env")).toString(), "old");
});

for (const args of [["--backup=numbered", "--backup"], ["--back"], ["--backup", "--backup=simple"]]) {
  test(`mv ${args.join(" ")} selects the last backup option`, async t => {
    const fs = await fixture({ input: "new", output: "old" });
    t.after(() => fs.destroy());
    const result = await run("mv", [...args, "input", "output"], { fs, env: { VERSION_CONTROL: "simple" } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/output")).toString(), "new");
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/output~")).toString(), "old");
    await assert.rejects(statFusePath(fs, "/work/output.~1~"), { code: "ENOENT" });
  });
}

test("mv restores the destination if source rename fails", async () => {
  const backing = await fixture({ input: "new", output: "old" });
  const fs = backing, rename = fs.rename!.bind(fs);
  let refused = false;
  fs.rename = async (parent, name, destination, newName, options) => {
    if (new TextDecoder().decode(name) === "input") {
      refused = true;
      throw new FsError("EACCES", { path: "/work/input" });
    }
    await rename(parent, name, destination, newName, options);
  };
  assert.equal((await run("mv", ["-b", "input", "output"], { fs })).exitCode, 1);
  assert.equal(refused, true);
  assert.equal(Buffer.from(await readFuseFile(backing, "/work/output")).toString(), "old");
  assert.equal(Buffer.from(await readFuseFile(backing, "/work/input")).toString(), "new");
  await assert.rejects(statFusePath(backing, "/work/output~", {followFinal:false}), { code: "ENOENT" });
});

test("mv backs up a destination symlink itself", async () => {
  const fs = await fixture({ input: "new", referent: "kept" });
  await symlinkFusePath(fs, "referent", "/work/output");
  const result = await run("mv", ["-b", "input", "output"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await readlinkFusePath(fs, "/work/output~"), "referent");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/referent")).toString(), "kept");
});

test("mv simple backups replace an older backup", async () => {
  const fs = await fixture({ input: "new", output: "old", "output~": "older" });
  const result = await run("mv", ["--backup=simple", "input", "output"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/output~")).toString(), "old");
});
