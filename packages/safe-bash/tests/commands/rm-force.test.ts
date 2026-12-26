import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";
import { filesystemCommands } from "../../src/commands/filesystem.js";
import { fixture, run } from "./helpers.js";

const commands = filesystemCommands().filter(command => command.name === "rm");

// Recorded GNU coreutils 9.7 behavior: directory-qualified nonexistent paths
// are ignored with force, without collapsing components or deleting real files.
for (const operand of ["a/", "a//", "a/child", "a/../b", "missing/../b"]) {
  test(`rm force preserves files for ${operand}`, async () => {
    const fs = await fixture({ a: "KEEP", b: "KEEP" });
    for (const flags of [["-f"], ["-rf"], ["-df"], ["-fv"], ["--force"], ["-if"]]) {
      const result = await run("rm", [...flags, operand], { fs, commands });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
    }
    for (const flags of [[], ["-fi"]]) {
      const result = await run("rm", [...flags, operand], { fs, commands });
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes(operand.startsWith("missing") ? "ENOENT" : "ENOTDIR"));
    }
    for (const name of ["a", "b"]) assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/work/${name}`)), "KEEP");
  });
}

test("public Shell ignores rm force ENOTDIR and continues removing valid operands", async context => {
  const fs = await fixture({ a: "KEEP", b: "KEEP", remove: "REMOVE" });
  const shell = new Shell({ fs, cwd: "/work" }).register(commands[0]!);
  context.after(() => shell.dispose());
  const result = await shell.exec("rm -f a/ remove");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "");
  for (const name of ["a", "b"]) assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/work/${name}`)), "KEEP");
  assert.equal(result.stderr, "");
  await assert.rejects(readFuseFile(fs, "/work/remove"), { code: "ENOENT" });
});

for (const code of ["EACCES", "ENOMEM"] as const) {
  test(`rm force preserves ${code}`, async context => {
    const fs = await fixture();
    context.mock.method(fs, "lookup", async () => { throw new FsError(code); });
    const result = await run("rm", ["-f", "a/"], { fs, commands });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(code));
  });
}

test("rm force preserves cancellation accompanying ENOTDIR", async context => {
  const fs = await fixture();
  const controller = new AbortController();
  const reason = new Error("cancel removal");
  context.mock.method(fs, "lookup", async () => { controller.abort(reason); throw new FsError("ENOTDIR"); });
  await assert.rejects(run("rm", ["-f", "a/"], { fs, commands, signal: controller.signal }), error => error === reason);
});
