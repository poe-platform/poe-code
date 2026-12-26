import assert from "node:assert/strict";
import { test } from "node:test";
import { arraysExtension } from "../../src/shell/extensions/arrays/index.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.3 behavior, LC_ALL=C.
for (const command of ["declare", "typeset"]) for (const extensions of [[], [arraysExtension()]]) {
  for (const [label, initial, declaration, inspect, stdout, rejected] of [
    ["scalar", "readonly v=old", "+r v", "declare -p v",
      'status:1\ndeclare -r v="old"\n', true],
    ["integer", "declare -ir v=7", "+r v", "declare -p v",
      'status:1\ndeclare -ir v="7"\n', true],
    ["indexed array", "declare -ar v=(one two)", "+r v", "declare -p v",
      'status:1\ndeclare -ar v=([0]="one" [1]="two")\n', true],
    ["associative array", "declare -Ar v=([one]=first)", "+r v", 'say "${v[one]}:${v@a}:${#v[@]}"',
      "status:1\nfirst:Ar:1\n", true],
    ["nameref target", "readonly v=old; declare -n ref=v", "+r ref", "declare -p v ref",
      'status:1\ndeclare -r v="old"\ndeclare -n ref="v"\n', true],
    ["readonly nameref to writable target", "v=old; declare -rn ref=v", "+r ref", "declare -p v ref",
      'status:0\ndeclare -- v="old"\ndeclare -nr ref="v"\n', false],
    ["later writable operand", "readonly v=old", "+r v w=made", "declare -p v w",
      'status:1\ndeclare -r v="old"\ndeclare -- w="made"\n', true],
    ["export removal", "export v=old; readonly v", "+rx v", "declare -p v",
      'status:1\ndeclare -rx v="old"\n', true],
    ["print only", "readonly v=old", "+r -p v", "declare -p v",
      'declare -r v="old"\nstatus:0\ndeclare -r v="old"\n', false],
    ["writable variable", "v=old", "+r v", "declare -p v",
      'status:0\ndeclare -- v="old"\n', false],
    ["absent variable", "unset v", "+r v", "declare -p v",
      'status:0\ndeclare -- v\n', false],
  ] as const) {
    test(`${command} +r: ${label} (arrays=${extensions.length})`, async t => {
      const { shell } = setup({ env: { LC_ALL: "C" }, extensions });
      t.after(() => shell.dispose());
      const result = await shell.exec(`${initial}; ${command} ${declaration}; say "status:$?"; ${inspect}`);
      assert.equal(result.stdout, stdout);
      assert.equal(result.stderr, rejected ? `shell: line 1: ${command}: v: readonly variable\n` : "");
      assert.equal(result.exitCode, 0);
    });
  }
}

for (const [label, source, stdout, diagnostic] of [
  ["assigned value", 'readonly v=old; declare +r v=new; say "$?"; declare -p v',
    '1\ndeclare -r v="old"\n', "v: readonly variable"],
  ["local variable", 'f(){ local -r v=old; local +r v; say "$?"; declare -p v; }; f',
    '1\ndeclare -r v="old"\n', "v: readonly variable"],
  ["global in function", 'readonly v=global; f(){ declare -g +r v; say "$?"; }; f; declare -p v',
    '1\ndeclare -r v="global"\n', "declare: v: readonly variable"],
] as const) {
  test(`readonly removal control: ${label}`, async t => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, `shell: line 1: ${diagnostic}\n`);
    assert.equal(result.exitCode, 0);
  });
}
