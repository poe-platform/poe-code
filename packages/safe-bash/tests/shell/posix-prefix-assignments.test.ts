import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { basicCommands } from "../../src/commands/basic.js";
import { Shell } from "../../src/shell/shell.js";

// Recorded GNU Bash 5.2.21, LC_ALL=C. Prefixes persist only for direct
// special builtins in POSIX mode; ordinary commands retain their temporary scope.
for (const [source, value] of [
  ['set -o posix; x=old; x=new :', "new"],
  ['set -o posix; x=old; x=new eval ":"', "new"],
  ['set -o posix; x=old; x=new eval "x=changed"', "changed"],
  ['set -o posix; unset x; x=new :', "new"],
  ['set -o posix; x=old; x=new export y=yes', "new"],
  ['set -o posix; x=old; x=new readonly y=yes', "new"],
  ['set -o posix; x=old; set -- arg; x=new shift', "new"],
  ['set -o posix; x=old; x=new true', "old"],
  ['set -o posix; x=old; x=new command :', "old"],
  ['set -o posix; x=old; x=new builtin :', "old"],
  ['set -o posix; x=old; x=new command eval "x=changed"', "old"],
  ['set -o posix; x=old; x=new unset x', "old"],
  ['set -o posix; x=old; x=new eval "unset x"', "old"],
  ['set -o posix; x=old; x=new set +o posix', "old"],
  ['x=old; x=new set -o posix', "old"],
  ['x=old; x=new :', "old"],
  ['x=old; x=new eval "x=changed"', "old"],
  ['set -o posix; set +o posix; x=old; x=new :', "old"],
] as const) {
  test(`prefix assignment: ${source}`, async t => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    t.after(() => shell.dispose());

    const result = await shell.exec(`${source}; echo "$x"`, { onState() {} });

    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [`${value}\n`, "", 0]);
    assert.equal(result.state?.variables.x, value);
  });
}

test("POSIX colon assignments persist through middleware dispatch and restored state", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } });
  shell.register(basicCommands().find(command => command.name === "echo")!);
  shell.use(async (_context, next) => next());
  t.after(() => shell.dispose());

  const result = await shell.exec("set -o posix; x=old; x=new :", { onState() {} });
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["", "", 0]);
  assert.equal(result.state?.variables.x, "new");
  const restored = await shell.exec('echo "$x"', { state: result.state });
  assert.deepEqual([restored.stdout, restored.stderr, restored.exitCode], ["new\n", "", 0]);
});

test("a failing POSIX eval keeps its prefix assignment and exit status", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } });
  t.after(() => shell.dispose());

  const result = await shell.exec('set -o posix; x=old; x=new eval "false"', { onState() {} });

  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["", "", 1]);
  assert.equal(result.state?.variables.x, "new");
});
