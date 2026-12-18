import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/core.js";
import { basicCommands } from "../../src/commands/basic.js";

// Recorded GNU Bash 5.2 behavior: replacement skips the old EXIT trap even
// when the launched command returns a status also used for launch failures.
for (const status of [0, 42, 126, 127]) {
  test(`exec replacement skips EXIT cleanup with status ${status}`, async context => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) shell.register(command);
    const result = await shell.exec(`trap 'echo cleanup; echo cleanup > /result; exit 9' EXIT; exec bash -c 'echo done; echo replacement > /result; exit ${status}'; echo unreachable`);
    assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["done\n", "", status]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/result")), "replacement\n");
  });
}

for (const [command, status] of [["/missing", 127], ["/blocked", 126]] as const) {
  test(`exec launch failure retains EXIT cleanup: ${command}`, async context => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/blocked", new TextEncoder().encode("echo unreachable\n"), { mode: 0o644 });
    const shell = new Shell({ fs });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) shell.register(command);
    const result = await shell.exec(`trap 'echo cleanup > /result; echo cleanup' EXIT; exec ${command}; echo unreachable`);
    assert.equal(result.stdout, "cleanup\n");
    assert.equal(result.exitCode, status);
    assert.ok(result.stderr.includes(command), result.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/result")), "cleanup\n");
  });
}

test("redirection-only exec retains EXIT cleanup and continues the shell", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs });
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.register(command);
  const result = await shell.exec("trap 'echo cleanup' EXIT; exec > /result; echo continued; exit 42");
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["", "", 42]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/result")), "continued\ncleanup\n");
});

test("exec inside a function skips only the replaced shell's EXIT trap", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.register(command);
  const result = await shell.exec(`trap 'echo parent' EXIT; (trap 'echo replaced' EXIT; f() { exec bash -c 'trap "echo child" EXIT; echo done; exit 42'; }; f); echo status:$?`);
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["done\nchild\nstatus:42\nparent\n", "", 0]);
});
