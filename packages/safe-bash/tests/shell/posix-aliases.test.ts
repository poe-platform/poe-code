import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { basicCommands } from "../../src/commands/basic.js";
import { Shell } from "../../src/shell/shell.js";

test("alias formatting follows POSIX mode and preserves explicit -p", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  const result = await shell.exec("alias ship='echo success'; set -o posix; alias; alias ship; alias -p; set +o posix; alias ship");
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], [
    "ship='echo success'\nship='echo success'\nalias ship='echo success'\nalias ship='echo success'\n", "", 0,
  ]);
});

// Recorded GNU Bash 5.2.21, LC_ALL=C: entering POSIX mode enables aliases
// for fresh input, including eval, without expanding an already-parsed command.
for (const options of ["set -o posix", "shopt -so posix"]) {
  test(`POSIX alias expansion in eval after ${options}`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    context.after(() => shell.dispose());

    const result = await shell.exec(`${options}; alias ship='echo success'; eval ship`, { onState() {} });

    assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["success\n", "", 0]);
    assert.equal(result.state?.options?.expand_aliases, true);
  });
}

test("POSIX aliases expand only in newly parsed input", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } });
  shell.register(basicCommands().find(command => command.name === "echo")!);
  context.after(() => shell.dispose());

  const result = await shell.exec(`set -o posix; alias ship='echo success'; ship 2>/dev/null; echo "$?"
ship`, { onState() {} });

  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["127\nsuccess\n", "", 0]);
  assert.equal(result.state?.options?.expand_aliases, true);
});
