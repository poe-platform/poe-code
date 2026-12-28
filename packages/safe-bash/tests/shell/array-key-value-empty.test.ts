import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

for (const nounset of [false, true]) {
  for (const source of [
    "declare -a a",
    "a=()",
    "a=([3]=last); unset 'a[3]'",
    "declare -A a",
    "declare -A a=()",
    "declare -A a=([key]=last); unset 'a[key]'",
    "declare -ai a=()",
    "declare -Al a=()",
  ]) {
    test(`empty quoted @K members, nounset=${nounset}: ${source}`, async t => {
      const { shell } = setup({ env: { LC_ALL: "C.UTF-8" } });
      t.after(() => shell.dispose());
      const result = await shell.exec(`
        ${nounset ? "set -u" : "set +u"}
        ${source}
        check() { args "$#" "$@"; }
        check "\${a[@]@K}"
        b=("\${a[@]@K}")
        args "\${#b[@]}" L "\${b[@]}" R
        check "\${a[*]@K}"
        check "\${a[@]@k}"
      `);
      assert.deepEqual([result.stdout, result.stderr, result.exitCode],
        ['["0"]["0","L","R"]["1",""]["0"]', "", 0]);
    });
  }
}

test("empty @K members preserve independent quotes and surrounding text", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec('a=(); args "${a[@]@K}""" "pre${a[@]@K}post" "${a[@]@K}${a[*]@K}"');
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ['["","prepost"]', "", 0]);
});

test("@K keeps scalar quoting and populated key/value serialization", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec(`
    set -u
    value=; a=([3]=""); declare -A b=([key]="two words")
    check() { args "$#" "$@"; }
    check "\${value@K}" "\${a[@]@K}" "\${a[*]@K}" "\${b[@]@K}" "\${b[*]@K}"
    check "\${a[@]@k}" "\${b[@]@k}"
  `);
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], [
    JSON.stringify(["5", "''", '3 ""', '3 ""', 'key "two words" ', 'key "two words" '])
      + JSON.stringify(["4", "3", "", "key", "two words"]),
    "", 0,
  ]);
});
