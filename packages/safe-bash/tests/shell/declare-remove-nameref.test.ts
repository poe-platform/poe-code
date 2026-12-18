import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21 behavior with LC_ALL=C.
for (const [label, initial, declaration, expected, declarations] of [
  ["replacement", "y=old; declare -n x=y", "declare +n x=updated", "y updated", 'declare -- x="y"\ndeclare -- y="updated"\n'],
  ["append", "y=old; declare -n x=y", "declare +n x+=more", "y oldmore", 'declare -- x="y"\ndeclare -- y="oldmore"\n'],
  ["typeset alias", "y=old; declare -n x=y", "typeset +n x=updated", "y updated", 'declare -- x="y"\ndeclare -- y="updated"\n'],
  ["indexed target", "y=(old tail); declare -n x=y", "declare +n x+=more", "y oldmore tail", 'declare -- x="y"\ndeclare -a y=([0]="oldmore" [1]="tail")\n'],
  ["element target", 'y=(old tail); declare -n x="y[1]"', "declare +n x+=more", "y[1] old tailmore", 'declare -- x="y[1]"\ndeclare -a y=([0]="old" [1]="tailmore")\n'],
  ["array conversion", "y=old; declare -n x=y", "declare -a +n x=updated", "y updated", 'declare -- x="y"\ndeclare -a y=([0]="updated")\n'],
  ["compound assignment", "y=old; declare -n x=y", "declare +n x=(updated tail)", "y updated tail", 'declare -- x="y"\ndeclare -a y=([0]="updated" [1]="tail")\n'],
  ["target attribute", "y=old; declare -n x=y", "declare +n -u x=updated", "y UPDATED", 'declare -- x="y"\ndeclare -u y="UPDATED"\n'],
  ["no assignment", "y=old; declare -n x=y", "declare +n x", "y old", 'declare -- x="y"\ndeclare -- y="old"\n'],
] as const) {
  test(`removing a nameref applies the declaration to its target: ${label}`, async context => {
    const { shell, commands } = setup({ env: { LC_ALL: "C" } });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) commands.register(command);
    const result = await shell.exec(`${initial}; ${declaration}; status=$?; echo "$x \${y[*]}"; declare -p x y; exit "$status"`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${expected}\n${declarations}`);
  });
}

test("local nameref removal assigns the local binding", async context => {
  const { shell } = setup({ env: { LC_ALL: "C" } });
  context.after(() => shell.dispose());
  const result = await shell.exec('y=old; f() { local -n x=y; local +n x+=more; status=$?; declare -p x y; return "$status"; }; f');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, 'declare -- x="ymore"\ndeclare -- y="old"\n');
});

test("removal follows the last reference in a chain", async context => {
  const { shell } = setup({ env: { LC_ALL: "C" } });
  context.after(() => shell.dispose());
  const result = await shell.exec('y=old; declare -n bridge=y x=bridge; declare +n x+=more; status=$?; declare -p x bridge y; exit "$status"');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, 'declare -n x="bridge"\ndeclare -- bridge="y"\ndeclare -- y="oldmore"\n');
});

test("a failed assignment preserves the nameref and readonly target", async context => {
  const { shell } = setup({ env: { LC_ALL: "C" } });
  context.after(() => shell.dispose());
  const result = await shell.exec('declare -n x=y; readonly y=old; declare +n x=updated; status=$?; declare -p x y; exit "$status"');
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /declare: x: readonly variable/u);
  assert.equal(result.stdout, 'declare -n x="y"\ndeclare -r y="old"\n');
});
