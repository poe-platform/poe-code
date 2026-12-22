import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash behavior with LC_ALL=C: an element diagnostic keeps status zero.
for (const [declaration, reference, operand, expected] of [
  ["x=(first second)", "declare -n r='x[1]'", "r", "updated second"],
  ["x=(first second)", "declare -n r='x[1]'", "r=new", "updated new"],
  ["x=(first second)", "declare -n r='x[1]'", "r+=new", "updated secondnew"],
  ["x=(first second)", "declare -n r=inner inner='x[1]'", "r", "updated second"],
  ["declare -A x=([0]=first [1]=second)", "declare -n r='x[1]'", "r", "updated second"],
] as const) {
  test(`readonly element nameref preserves sibling writes: ${declaration}; ${reference}; ${operand}`, async t => {
    const { shell, commands } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    for (const command of basicCommands()) commands.register(command);
    const result = await shell.exec(`${declaration}; ${reference}; readonly ${operand}; echo "status $?"; x[0]=updated; echo "\${x[0]} \${x[1]}"`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, `status 0\n${expected}\n`);
    assert.equal(result.stderr, "shell: line 1: readonly: `x[1]': not a valid identifier\n");
  });
}

for (const [target, declaration] of [["x", "readonly r"], ["x[1]", "declare -r r"]]) {
  test(`${declaration} still freezes the whole array through ${target}`, async t => {
    const { shell, commands } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    for (const command of basicCommands()) commands.register(command);
    const result = await shell.exec(`x=(first second); declare -n r='${target}'; ${declaration}; echo "status $?"; x[0]=updated; echo WRONG`);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "status 0\n");
    assert.equal(result.stderr, "shell: line 1: x: readonly variable\n");
  });
}
