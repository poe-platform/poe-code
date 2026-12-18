import assert from "node:assert/strict";
import { test } from "node:test";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

for (const command of ["read", "read -d '|'"]) {
  for (const escaped of [false, true]) {
    test(`${command} into REPLY fits the expansion budget: escaped=${escaped}`, async context => {
      const { shell } = setup();
      context.after(() => shell.dispose());
      const stdin = (escaped ? "\\a" : "a").repeat(50_000) + (command === "read" ? "\n" : "|");
      const result = await shell.exec(`${command}; args "$?" "\${#REPLY}"`, {
        stdin, limits: { maxExpansionBytes: 2_000_000 },
      });
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, '["0","50000"]');
    });
  }
}

test("read into REPLY still accounts for retained input storage", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  await assert.rejects(shell.exec("read", {
    stdin: "\\a".repeat(50_000) + "\n", limits: { maxExpansionBytes: 32_000 },
  }), error => error instanceof ShellLimitError && error.limit === "maxExpansionBytes");
});

for (const [command, stdin, expected] of [
  ["read", " a\\ b\\\n c\nTAIL", ["0", " a b c", "TAIL"]],
  ["read -d '|'", "a\\|b|TAIL", ["0", "a|b", "TAIL"]],
  ["read", "a\\ b", ["1", "a b", ""]],
  ["read -r", "a\\ b\nTAIL", ["0", "a\\ b", "TAIL"]],
] as const) {
  test(`${command} into REPLY preserves escapes and cursor: ${JSON.stringify(stdin)}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`${command}; code=$?; value=$REPLY; read -r; args "$code" "$value" "$REPLY"`, { stdin });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, JSON.stringify(expected));
  });
}
