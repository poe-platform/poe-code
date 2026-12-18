import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2 behavior with LC_ALL=C.
for (const [kind, value, selected] of [
  ["a", "(a b)", '"${x[@]} ${y[@]}"'],
  ["A", "([key]=a [other]=b)", '"${x[key]} ${x[other]} ${y[key]} ${y[other]}"'],
] as const) {
  for (const declaration of ["declare", "typeset"]) {
    test(`${declaration} -${kind} follows a whole-array nameref`, async t => {
      const { shell, commands } = setup({ env: { LC_ALL: "C" } });
      t.after(() => shell.dispose());
      for (const command of basicCommands()) commands.register(command);
      const session = shell.createSession();
      const result = await session.exec(`declare -n x=y; y=old; ${declaration} -${kind} x=${value}; status=$?; echo ${selected}; exit "$status"`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "a b a b\n");

      const first = kind === "a" ? "0" : "key";
      const second = kind === "a" ? "1" : "other";
      const after = await session.exec(`x[${first}]=changed; args "\${!x}" "\${x[${first}]}" "\${x[${second}]}" "\${y[${first}]}" "\${y[${second}]}"`);
      assert.equal(after.exitCode, 0);
      assert.equal(after.stderr, "");
      assert.deepEqual(JSON.parse(after.stdout), ["y", "changed", "b", "changed", "b"]);
    });
  }
}

for (const [source, expected] of [
  ['declare -n x=inner inner=y; y=old; declare -au x+=(a b); args "${!x}" "${y[@]}"', '["y","old","A","B"]'],
  ['y=old; f() { local -n x=y; declare -a x=(a b); args "${!x}" "${y[@]}"; }; f; args "$y"', '["y","a","b"]["old"]'],
  ['declare -n x=y; y=old; f() { declare -a x=(a b); args "${x[@]}" "$y"; }; f', '["a","b","old"]'],
  ['declare -A y=([keep]=old); declare -n x=y; declare -A x+=([key]=new); args "${!x}" "${y[keep]}" "${y[key]}"', '["y","old","new"]'],
  ['declare -n x=y; y=old; declare -a x=(); args "${!x}" "${#x[@]}" "${#y[@]}"', '["y","0","0"]'],
] as const) {
  test(`compound declaration reference scope: ${source}`, async t => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  });
}

for (const kind of ["a", "A"]) {
  test(`declare -${kind} rejects an element nameref without changing its target`, async t => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    const session = shell.createSession();
    const result = await session.exec(`y=old; declare -n x='y[0]'; declare -${kind} x=([0]=new)`);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "shell: line 1: `y[0]': not a valid identifier\n");
    const after = await session.exec('args "${!x}" "$x" "$y"');
    assert.equal(after.exitCode, 0);
    assert.equal(after.stderr, "");
    assert.deepEqual(JSON.parse(after.stdout), ["y[0]", "old", "old"]);
  });
}
