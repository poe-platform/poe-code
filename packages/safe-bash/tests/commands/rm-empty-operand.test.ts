import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { filesystemCommands } from "../../src/commands/filesystem.js";
import { Shell } from "../../src/shell/index.js";
import { fixture } from "./helpers.js";

const commands = filesystemCommands().filter(command => command.name === "rm");

// Recorded GNU coreutils 9.7: force ignores the empty name, never the cwd.
for (const args of ["-f ''", "-rf ''", "-rfv ''", "--force ''", "-if ''", "-f missing", "-rf '' missing"]) {
  test(`rm ${args} silently preserves existing files`, async t => {
    const fs = await fixture({ sentinel: "KEEP", "dir/child": "KEEP" });
    const shell = new Shell({ fs, cwd: "/work" }).register(commands[0]!);
    t.after(() => shell.dispose());
    const result = await shell.exec(`rm ${args}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    for (const path of ["/work/sentinel", "/work/dir/child"]) {
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, path)), "KEEP");
    }
  });
}

for (const [args, stderr] of [
  ["''", "rm: ENOENT: no such file or directory ''\n"],
  ["-r ''", "rm: ENOENT: no such file or directory ''\n"],
  ["-fi ''", "rm: ENOENT: no such file or directory ''\n"],
  ...[".", "..", "/"].map(operand => [
    `-rf '' ${operand}`,
    `rm: EBUSY: refusing to remove root, '.' or '..' '${operand === "/" ? "/" : `/work/${operand}`}'\n`,
  ]),
]) {
  test(`rm ${args} retains operand errors and existing files`, async t => {
    const fs = await fixture({ sentinel: "KEEP" });
    const shell = new Shell({ fs, cwd: "/work" }).register(commands[0]!);
    t.after(() => shell.dispose());
    const result = await shell.exec(`rm ${args}`);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/sentinel")), "KEEP");
  });
}

test("rm -f continues to remove named files around empty operands", async t => {
  const fs = await fixture({ sentinel: "KEEP", a: "REMOVE", b: "REMOVE" });
  const shell = new Shell({ fs, cwd: "/work" }).register(commands[0]!);
  t.after(() => shell.dispose());
  const result = await shell.exec("rm -f '' a '' b ''");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/sentinel")), "KEEP");
  for (const path of ["/work/a", "/work/b"]) await assert.rejects(statFusePath(fs, path), { code: "ENOENT" });
});
