import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../src/commands/basic.js";
import { Shell } from "../../src/shell/shell.js";

// Recorded GNU Bash 5.2: POSIX readonly prefix failures terminate execution,
// including in a conditional list; default Bash still dispatches the command.
for (const [mode, command, stdout, exitCode] of [
  ["set -o posix;", "x=2 echo wrong", "", 1],
  ["set -o posix;", "x=2 echo wrong || echo recovered", "", 1],
  ["", "x=2 echo wrong", "wrong\npublished\n", 0],
  ["set -o posix; set +o posix;", "x=2 echo wrong", "wrong\npublished\n", 0],
] as const) {
  test(`readonly prefix: ${mode} ${command}`, async t => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    t.after(() => shell.dispose());

    const result = await shell.exec(`${mode} readonly x=1; ${command}; echo published`, { onState() {} });

    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [
      stdout, "shell: line 1: x: readonly variable\n", exitCode,
    ]);
    assert.ok(result?.state?.variables);
    assert.equal(result.state?.variables.x, "1");
  });
}

test("POSIX readonly prefixes stop before redirections and registered command dispatch", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/output", new TextEncoder().encode("retained"));
  const shell = new Shell({ fs, env: { LC_ALL: "C" } });
  let dispatched = false;
  shell.register({ name: "publish", async execute() { dispatched = true; return { exitCode: 0 }; } });
  t.after(() => shell.dispose());

  const result = await shell.exec("set -o posix; readonly x=1; y=temporary x=2 publish >/output 2>&1; publish", { onState() {} });

  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["", "shell: line 1: x: readonly variable\n", 1]);
  assert.equal(dispatched, false);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), "retained");
  assert.ok(result?.state?.variables);
  assert.equal(result.state?.variables.x, "1");
  assert.equal(result.state?.variables.y, undefined);
});
