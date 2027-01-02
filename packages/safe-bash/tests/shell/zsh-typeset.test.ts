import assert from "node:assert/strict";
import test from "node:test";
import { quoteShellOperand } from "safe-bash-contracts/escaping";
import { setup } from "./helpers.js";

// Recorded Bash 5.2 and Zsh 5.9: +x listing does not change exported values.
for (const [interpreter, expected] of [
  ["bash", ["ALPHA='one two'", "BETA=2"]],
  ["zsh", ["ALPHA", "BETA"]],
] as const) {
  test(`${interpreter} typeset +x keeps its own listing semantics`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const script = 'export BETA=2 ALPHA="one two"; PRIVATE=hidden; typeset +x';
    const result = await shell.exec(`${interpreter} -c ${quoteShellOperand(script)}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const lines = result.stdout.split("\n");
    assert.deepEqual(lines.filter(line => line.startsWith("ALPHA") || line.startsWith("BETA")), expected);
    if (interpreter === "zsh") assert.ok(!lines.some(line => line.includes("=") || line === "PRIVATE"));
    const retained = await shell.exec(`${interpreter} -c ${quoteShellOperand('export ALPHA="one two"; typeset +x >/dev/null; envget ALPHA')}`);
    assert.equal(retained.exitCode, 0, retained.stderr);
    assert.equal(retained.stdout, "one two");
  });
}
