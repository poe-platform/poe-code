import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";
import { basicCommands } from "../../src/commands/basic.js";

test("array attribute removal stops errexit before publication", async () => {
  const { shell, commands } = setup();
  for (const command of basicCommands()) commands.register(command);
  try {
    // Recorded GNU Bash 5.2.21 result: empty stdout and status 1.
    const result = await shell.exec("set -e; a=(x); declare +a a; echo published");
    assert.equal(result.stdout, "");
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("cannot destroy array variables"), result.stderr);
  } finally { await shell.dispose(); }
});

for (const kind of ["a", "A"]) {
  test(`removing ${kind} preserves the binding and rejects its initializer`, async () => {
    const { shell } = setup();
    try {
      const result = await shell.exec(`declare -${kind} a=([0]=old [2]=kept); before=$(declare -p a); declare +${kind} a=new; result=$?; after=$(declare -p a); say "$result"; say "$before"; say "$after"; exit "$result"`);
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes("cannot destroy array variables"), result.stderr);
      const [status, before, after] = result.stdout.trimEnd().split("\n");
      assert.equal(status, "1");
      assert.ok(before);
      assert.ok(before.includes("old") && before.includes("kept"), before);
      assert.equal(after, before);
    } finally { await shell.dispose(); }
  });
}
