import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";
import { basicCommands } from "../../src/commands/basic.js";

// Recorded GNU Bash 5.2 behavior: each new Bash initializes IFS, even when
// inherited from the environment; an explicit unset in that child persists.
for (const prefix of ["", "export IFS=:", "unset IFS"]) {
  test(`nested Bash initializes IFS under nounset (${prefix || "default"})`, async t => {
    const { shell, commands } = setup({ env: { LC_ALL: "C" } });
    for (const command of basicCommands()) commands.register(command);
    t.after(() => shell.dispose());
    const result = await shell.exec(`${prefix ? `${prefix}; ` : ""}bash -uc 'x=$IFS; echo ok; args "$x"; IFS=:; IFS=$x; args "$IFS"'`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, 'ok\n[" \\t\\n"][" \\t\\n"]');
  });
}

test("nested Bash preserves explicitly unset IFS", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec("bash -uc 'unset IFS; args \"${IFS+set}\"; x=$IFS; say unreachable'");
  assert.equal(result.stdout, '[""]');
  assert.equal(result.exitCode, 127);
  assert.ok(result.stderr.startsWith("bash: line 1: IFS: unbound variable\n"));
});
