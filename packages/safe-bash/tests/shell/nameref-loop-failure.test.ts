import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// GNU Bash 5.2.21, LC_ALL=C: a failed loop binding returns status 1.
for (const limits of [undefined, { maxExpansionBytes: 1024 * 1024 }]) {
  test(`invalid nameref loop target allows script recovery, bounded=${!!limits}`, async context => {
    const { shell, commands } = setup(limits === undefined ? {} : { limits });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) commands.register(command);
    const result = await shell.exec('declare -n r=x; x=initial; for r in valid bad-name; do echo ran; done; echo "recovered $?"');
    assert.equal(result.stdout, "ran\nrecovered 1\n");
    assert.equal(result.stderr, "shell: line 1: bad-name: invalid name reference\n");
    assert.equal(result.exitCode, 0);
  });

  for (const [label, prefix, recovery, stdout, exitCode] of [
    ["sequential recovery", "", '; say "recovered $? $x $valid ${!r} ${later-unset}"', "ran\nrecovered 1 initial changed valid unset\n", 0],
    ["conditional recovery with errexit", "set -e; ", ' || say "recovered $? $x $valid ${!r} ${later-unset}"', "ran\nrecovered 1 initial changed valid unset\n", 0],
    ["errexit", "set -e; ", "; say unreachable", "ran\n", 1],
    ["final loop status", "", "", "ran\n", 1],
  ] as const) {
    test(`invalid nameref loop target: ${label}, bounded=${!!limits}`, async context => {
      const { shell } = setup(limits === undefined ? {} : { limits });
      context.after(() => shell.dispose());
      const result = await shell.exec(`${prefix}declare -n r=x; x=initial; for r in valid bad-name later; do r=changed; say ran; done${recovery}`);
      assert.equal(result.stdout, stdout);
      assert.equal(result.stderr, "shell: line 1: bad-name: invalid name reference\n");
      assert.equal(result.exitCode, exitCode);
    });
  }
}
