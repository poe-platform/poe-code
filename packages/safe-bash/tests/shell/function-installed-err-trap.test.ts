import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";

// Recorded GNU Bash behavior. A function call can dispatch ERR only when
// an action was installed before the call, even if the function installs one.
for (const [name, before, body, after, journal, status] of [
  ["new handler runs once", "", "false", "", "rollback\n", 1],
  ["errtrace does not enable a new caller handler", "set -E;", "false", "", "rollback\n", 1],
  ["ignored handler does not enable function failure", "trap '' ERR;", "false", "", "rollback\n", 1],
  ["explicit return does not run new handler", "", "return 5", "", "", 5],
  ["new handler survives for later failure", "", "false", "false;", "rollback\nrollback\n", 1],
  ["successful function retains new handler", "", ":", "false;", "rollback\n", 1],
  ["other trap does not enable ERR", "trap ':' EXIT;", "false", "", "rollback\n", 1],
  ["existing handler enables function failure", "trap 'echo old >>journal' ERR;", "false", "", "rollback\nrollback\n", 1],
  ["existing handler enables explicit return", "trap 'echo old >>journal' ERR;", "return 5", "", "rollback\n", 5],
] as const) {
  for (const backgroundJobs of [false, true]) {
    test(`function-installed ERR: ${name} (backgroundJobs=${backgroundJobs})`, async t => {
      const fs = createMemoryFuseFileSystem();
      const shell = new Shell({ fs, backgroundJobs });
      for (const command of basicCommands()) shell.register(command);
      t.after(() => shell.dispose());

      const result = await shell.exec(
        `: >journal; ${before} f() { trap 'echo rollback >>journal' ERR; ${body}; }; f; ${after} echo "status=$?"; echo "$(<journal)"`,
        { stdin: "" },
      );

      assert.deepEqual([result.stdout, result.stderr, result.exitCode], [
        `status=${status}\n${journal || "\n"}`, "", 0,
      ]);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/journal")), journal);
    });
  }
}

for (const [body, journal, exitCode] of [
  ["false", "rollback\n", 1],
  ["return 5", "", 5],
] as const) {
  test(`function-installed ERR preserves errexit: ${body}`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs });
    for (const command of basicCommands()) shell.register(command);
    t.after(() => shell.dispose());

    const result = await shell.exec(
      `set -e; : >journal; f() { trap 'echo rollback >>journal' ERR; ${body}; }; f; echo unreachable`,
      { stdin: "" },
    );

    assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["", "", exitCode]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/journal")), journal);
  });
}
