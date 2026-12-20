import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

// Recorded GNU Bash results: the prefix belongs to the declaration, not the call.
for (const declaration of ["local", "declare", "typeset"]) {
  for (const [prefix, operand, inside] of [
    ["x=temp ", "-a x=(foo bar)", "declare -ax x=()"],
    ["", "-a x=(foo bar)", 'declare -a x=([0]="foo" [1]="bar")'],
    ["x=temp ", "x=foo", 'declare -x x="foo"'],
  ]) {
    test(`${prefix}${declaration} ${operand} restores the caller scalar`, async t => {
      const { shell } = setup({ env: { LC_ALL: "C" } });
      t.after(() => shell.dispose());
      const result = await shell.exec(`x=outer; f(){ ${prefix}${declaration} ${operand}; declare -p x; }; f; declare -p x; args "\${x[@]}"`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [
        0, `${inside}\ndeclare -- x="outer"\n["outer"]`, "",
      ]);
    });
  }
}

for (const [name, before, body, inside, after] of [
  ["existing local", "x=outer", "local x=inner; x=temp local -a x=(foo bar)", "declare -ax x=()", 'declare -- x="outer"'],
  ["caller array", "x=(outer tail)", "x=temp local -a x=(foo bar)", "declare -ax x=()", 'declare -a x=([0]="outer" [1]="tail")'],
  ["readonly local", "x=outer", "x=temp local -ar x=(foo bar)", "declare -arx x=()", 'declare -- x="outer"'],
  ["associative local", "x=outer", "x=temp local -A x=([key]=foo)", "declare -Ax x=()", 'declare -- x="outer"'],
  ["inherited local", "x=outer", "x=temp local -aI x=(foo bar)", "declare -ax x=()", 'declare -- x="outer"'],
  ["scalar initializer", "x=outer", "x=temp local -a x=foo", 'declare -ax x=([0]="foo")', 'declare -- x="outer"'],
  ["element initializer", "x=outer", "x=temp local -a x[2]=foo", 'declare -ax x=([2]="foo")', 'declare -- x="outer"'],
] as const) {
  test(`declaration prefix array preserves ${name}`, async t => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    const result = await shell.exec(`${before}; f(){ ${body}; declare -p x; }; f; declare -p x`);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `${inside}\n${after}\n`, ""]);
  });
}

test("temporary compound local evaluates values and subscripts before discarding elements", async t => {
  const { shell } = setup({ env: { LC_ALL: "C" } });
  t.after(() => shell.dispose());
  const result = await shell.exec('x=outer; n=0; f(){ x=temp local -a x=([n++]=$(err expanded; say foo)); declare -p x; }; f; declare -p x; args "$n" "${x[@]}"');
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [
    0, 'declare -ax x=()\ndeclare -- x="outer"\n["1","outer"]', "expanded\n",
  ]);
});
