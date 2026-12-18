import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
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
    assert.ok(result?.state?.variables);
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
  assert.ok(result?.state?.variables);
  assert.equal(result.state?.variables.x, "new");
  const restored = await shell.exec('echo "$x"', { state: result.state });
  assert.deepEqual([restored.stdout, restored.stderr, restored.exitCode], ["new\n", "", 0]);
});

test("a failing POSIX eval keeps its prefix assignment and exit status", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } });
  t.after(() => shell.dispose());

  const result = await shell.exec('set -o posix; x=old; x=new eval "false"', { onState() {} });

  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["", "", 1]);
  assert.ok(result?.state?.variables);
  assert.equal(result.state?.variables.x, "new");
});

// Recorded GNU Bash 5.2.21, LC_ALL=C. `builtin` retains source's POSIX
// assignment behavior, while `command` suppresses it.
for (const [mode, command, body, value, status] of [
  ["set -o posix;", "source", "x=final", "final", 0],
  ["set -o posix;", ".", "x=final", "final", 0],
  ["set -o posix;", "command source", "x=final", "old", 0],
  ["set -o posix;", "builtin source", "x=final", "final", 0],
  ["set -o posix;", "builtin .", "x=final", "final", 0],
  ["set -o posix;", "source", ":", "new", 0],
  ["set -o posix;", "builtin source", ":", "new", 0],
  ["set -o posix;", "source", "return 7", "new", 7],
  ["set -o posix;", "source", "unset x", "old", 0],
  ["", "source", "x=final", "old", 0],
] as const) {
  test(`source prefix assignment: ${mode} ${command}: ${body}`, async t => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", new TextEncoder().encode(body));
    const shell = new Shell({ fs, env: { LC_ALL: "C" } });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    t.after(() => shell.dispose());

    const result = await shell.exec(`${mode} x=old; x=new ${command} ./file; status=$?; echo "$x"; exit "$status"`, { onState() {} });

    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [`${value}\n`, "", status]);
    assert.ok(result?.state?.variables);
    assert.equal(result.state?.variables.x, value);
  });
}

// `command exec` retains descriptors but suppresses POSIX assignment
// persistence; `builtin exec` retains neither.
for (const [mode, command, value, retained] of [
  ["set -o posix;", "exec", "new", true],
  ["set -o posix;", "command exec", "old", true],
  ["set -o posix;", "builtin exec", "old", false],
  ["", "exec", "old", true],
] as const) {
  test(`redirection-only exec prefix assignment: ${mode} ${command}`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, env: { LC_ALL: "C" } });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    t.after(() => shell.dispose());

    const result = await shell.exec(`${mode} x=old; x=new ${command} 3>log; status=$?; echo "$status:$x"; echo retained >&3`, { onState() {} });

    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [
      `0:${value}\n`, retained ? "" : "shell: line 1: 3: Bad file descriptor\n", retained ? 0 : 1,
    ]);
    assert.ok(result?.state?.variables);
    assert.equal(result.state?.variables.x, value);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/log")), retained ? "retained\n" : "");
  });
}
