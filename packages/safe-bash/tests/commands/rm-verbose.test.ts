import { mkdirFusePath, readFuseFile, statFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { test } from "node:test";
import { FsError } from "../../src/contracts/index.js";
import { filesystemCommands } from "../../src/commands/filesystem.js";
import { Shell } from "../../src/shell/index.js";
import { fixture, run } from "./helpers.js";

const commands = filesystemCommands().filter(command => command.name === "rm");

test("rm -rv reports removed children before their directory", async context => {
  const fs = await fixture({ "d/f": "" });
  const shell = new Shell({ fs: fs, cwd: "/work" }).register(commands[0]!);
  context.after(() => shell.dispose());
  const result = await shell.exec("rm -rv d");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "removed 'd/f'\nremoved directory 'd'\n");
  await assert.rejects(statFusePath(fs, "/work/d", {followFinal:false}), { code: "ENOENT" });
});

for (const operand of ["d", "./d", "d/", "/work/d"]) {
  test(`rm --recursive --verbose preserves operand spelling ${operand}`, async () => {
    const fs = await fixture({ "d/nested/f": "contents", "keep/f": "retained" });
    await symlinkFusePath(fs, "../keep", "/work/d/link");
    const result = await run("rm", ["--recursive", "--verbose", operand], { fs, commands });
    const prefix = operand.endsWith("/") ? operand : `${operand}/`;
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdout.trimEnd().split("\n").sort(), [
      `removed '${prefix}link'`,
      `removed '${prefix}nested/f'`,
      `removed directory '${prefix}nested'`,
      `removed directory '${operand}'`,
    ].sort());
    assert.ok(result.stdout.indexOf(`removed '${prefix}nested/f'`) < result.stdout.indexOf(`removed directory '${prefix}nested'`));
    assert.ok(result.stdout.endsWith(`removed directory '${operand}'\n`));
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/keep/f")), "retained");
    await assert.rejects(statFusePath(fs, "/work/d", {followFinal:false}), { code: "ENOENT" });
  });
}

test("rm -dv labels empty directories and rm -fv does not report missing operands", async () => {
  const fs = await fixture({ file: "" });
  await mkdirFusePath(fs, "/work/empty");
  const directory = await run("rm", ["-dv", "empty"], { fs, commands });
  assert.equal(directory.exitCode, 0, directory.stderr);
  assert.equal(directory.stdout, "removed directory 'empty'\n");
  const files = await run("rm", ["-fv", "missing", "file"], { fs, commands });
  assert.equal(files.exitCode, 0, files.stderr);
  assert.equal(files.stderr, "");
  assert.equal(files.stdout, "removed 'file'\n");
});

test("rm -rv reports completed removals but not a failed file or its parent", async () => {
  const fs = await fixture({ first: "", "d/f": "retained" });
  const core = fs, unlink = core.unlink!.bind(core);
  core.unlink = async (parent, name, options) => {
    if (new TextDecoder().decode(name) === "f") throw new FsError("EACCES", { path: "/work/d/f" });
    return unlink(parent, name, options);
  };
  const result = await run("rm", ["-rv", "first", "d"], { fs, commands });
  assert.equal(result.exitCode, 1);
  assert.notEqual(result.stderr, "");
  assert.equal(result.stdout, "removed 'first'\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/d/f")), "retained");
});

test("rm -rfv does not report a directory that disappears before removal", async () => {
  const fs = await fixture();
  await mkdirFusePath(fs, "/work/d");
  const core = fs, rmdir = core.rmdir!.bind(core);
  core.rmdir = async (...args) => {
    await rmdir(...args);
    throw new FsError("ENOENT", { path: "/work/d" });
  };
  const result = await run("rm", ["-rfv", "d"], { fs, commands });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
});
