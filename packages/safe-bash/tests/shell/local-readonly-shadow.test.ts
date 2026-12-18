import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";
import { basicCommands } from "../../src/commands/basic.js";
import { arraysExtension } from "../../src/shell/extensions/arrays/index.js";

// Recorded GNU Bash 5.2 behavior, LC_ALL=C; no native shell runs in tests.
for (const [name, source, stdout, readonlyError, exitCode] of [
  ["nested local", 'outer(){ local -r x=outer; inner; echo "$x"; }; inner(){ local x=inner; echo "$x"; }; outer', "inner\nouter\n", false, 0],
  ["errexit and caller attributes", 'set -e; x=global; outer(){ local -r x=outer; inner; declare -p x; }; inner(){ local x=inner; x+=changed; echo "$x"; }; outer; echo "$x"', 'innerchanged\ndeclare -r x="outer"\nglobal\n', false, 0],
  ["intervening function", 'outer(){ local -r x=outer; middle; declare -p x; }; middle(){ inner; }; inner(){ local x=inner; echo "$x"; }; outer', 'inner\ndeclare -r x="outer"\n', false, 0],
  ["uninitialized shadow", 'outer(){ local -r x=outer; inner; declare -p x; }; inner(){ local x; echo "${x-unset}"; x=inner; echo "$x"; }; outer', 'unset\ninner\ndeclare -r x="outer"\n', false, 0],
  ["array caller", 'outer(){ local -ar x=(outer); inner; declare -p x; }; inner(){ local x=inner; echo "$x"; }; outer', 'inner\ndeclare -ar x=([0]="outer")\n', false, 0],
  ["compound array shadow", 'outer(){ local -r x=outer; inner; declare -p x; }; inner(){ local -a x=(inner); echo "$x"; }; outer', 'inner\ndeclare -r x="outer"\n', false, 0],
  ["uninitialized array shadow", 'outer(){ local -r x=outer; inner; declare -p x; }; inner(){ local -a x; x[0]=inner; echo "$x"; }; outer', 'inner\ndeclare -r x="outer"\n', false, 0],
  ["scalar shadow converted to array", 'outer(){ local -r x=outer; inner; declare -p x; }; inner(){ local x=inner; local -a x; echo "$x"; }; outer', 'inner\ndeclare -r x="outer"\n', false, 0],
  ["caller remains readonly", 'outer(){ local -r x=outer; inner; local x=changed; echo "$?:$x"; }; inner(){ local x=inner; echo "$x"; }; outer', 'inner\n1:outer\n', true, 0],
  ["readonly global", 'readonly x=global; inner(){ local x=inner; echo "$?:$x"; }; inner; declare -p x', '1:global\ndeclare -r x="global"\n', true, 0],
  ["same function", 'outer(){ local -r x=outer; local x=inner; echo "$?:$x"; }; outer', '1:outer\n', true, 0],
  ["inherited readonly attribute", 'outer(){ local -r x=outer; inner; }; inner(){ local -I x; declare -p x; x=inner; }; outer', 'declare -r x="outer"\n', true, 1],
] as const) {
  test(`readonly local shadow: ${name}`, async t => {
    const { shell, commands } = setup({ env: { LC_ALL: "C" } });
    for (const command of basicCommands()) commands.register(command);
    t.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, readonlyError ? "shell: line 1: x: readonly variable\n" : "");
    assert.equal(result.exitCode, exitCode);
  });
}

for (const extensions of [[], [arraysExtension()]]) for (const command of ["declare", "typeset"]) {
  test(`${command} shadows a caller's readonly local (arrays=${extensions.length})`, async t => {
    const { shell, commands } = setup({ extensions });
    for (const builtin of basicCommands()) commands.register(builtin);
    t.after(() => shell.dispose());
    const result = await shell.exec(`outer(){ local -r x=outer; inner; declare -p x; }; inner(){ ${command} x=inner; echo "$x"; }; outer`);
    assert.equal(result.stdout, 'inner\ndeclare -r x="outer"\n');
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}
