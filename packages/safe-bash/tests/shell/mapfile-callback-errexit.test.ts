import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

// Recorded GNU Bash behavior: callbacks evaluate errors independently of the
// condition surrounding mapfile, while still honoring the shell's errexit option.
for (const [name, prefix, callback, exitCode, stdout] of [
  ["errexit", "set -e; validate() { return 4; };", "validate", 4, ""],
  ["ERR trap", "trap 'say rollback; exit 9' ERR;", "false", 9, "rollback\n"],
  ["errexit disabled", "validate() { return 4; };", "validate", 0, "after\n"],
] as const) {
  const command = `mapfile -t -c1 -C ${callback} rows <<<record`;
  for (const [condition, invocation] of [
    ["direct", command],
    ["if", `if ${command}; then say published; fi`],
    ["or", `${command} || say recovered`],
  ]) {
    test(`mapfile callback ${name} in ${condition} invocation`, async context => {
      const { shell } = setup();
      context.after(() => shell.dispose());
      const result = await shell.exec(`${prefix} ${invocation}; say after`);
      assert.equal(result.exitCode, exitCode);
      assert.equal(result.stdout, name === "errexit disabled" && condition === "if" ? `published\n${stdout}` : stdout);
      assert.equal(result.stderr, "");
    });
  }
}

test("readarray callback honors errexit in an if condition", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec("set -e; if readarray -t -c1 -C false rows <<<record; then say published; fi");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
});
