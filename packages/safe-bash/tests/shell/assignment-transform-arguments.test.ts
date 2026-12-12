import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

// Recorded with GNU Bash 5.2.15; no native process is needed by these tests.
const cases: readonly [string, string[]][] = [
  ['declare -a a=([1]="one" [4]="four words"); args "${a[@]@A}"', ["declare", "-a", 'a=([1]="one" [4]="four words")']],
  ['declare -a a=([1]="one" [4]="four words"); args "${a[*]@A}"', ['declare -a a=([1]="one" [4]="four words")']],
  ['declare -a a=([1]="one" [4]="four words"); dump="${a[@]@A}"; args "$dump"', ['declare -a a=([1]="one" [4]="four words")']],
  ['declare -a a=([1]="one" [4]="four words"); declare dump="${a[@]@A}"; args "$dump"', ['declare -a a=([1]="one" [4]="four words")']],
  ['declare -a a=([1]="one" [4]="four words"); args "pre${a[@]@A}post"', ["predeclare", "-a", 'a=([1]="one" [4]="four words")post']],
  ['declare -Ar a=([alpha]="first val" [beta]="second"); args "${a[@]@A}"', ["declare", "-Ar", 'a=([alpha]="first val" [beta]="second" )']],
  ['declare -Ar a=([alpha]="first val" [beta]="second"); args "pre${a[@]@A}post"', ["predeclare", "-Ar", 'a=([alpha]="first val" [beta]="second" )post']],
  ['declare -A a=(); args "${a[@]@A}" "${a[*]@A}"', ["declare", "-A", "a=()", "declare -A a=()"]],
  ['declare -a a=(); args "${a[@]@A}" "${a[*]@A}"', ["declare", "-a", "a=()", "declare -a a=()"]],
  ['declare -a a; args "${a[@]@A}" "${a[*]@A}"', ["declare", "-a", "a", "declare -a a"]],
  ['declare -A a; args "${a[@]@A}" "${a[*]@A}"', ["declare", "-A", "a", "declare -A a"]],
  ['args "${missing[@]@A}"', []],
  ['args "pre${missing[@]@A}post"', ["prepost"]],
  ['a="hello world"; args "${a[@]@A}"', ["a='hello world'"]],
  ['declare -a a=([1]="one" [4]="four words"); IFS=; args "${a[@]@A}"', ["declare", "-a", 'a=([1]="one" [4]="four words")']],
  ['declare -a a=([1]="one" [4]="four words"); IFS=:; args "${a[@]@A}"', ['declare -a a=([1]="one" [4]="four words")']],
  ['declare -a a=([1]="one" [4]="four words"); IFS=a; args "pre${a[@]@A}post"', ["predecl", "re -", " ", '=([1]="one" [4]="four words")post']],
  ['declare -a a=([1]="one" [4]="four words"); IFS="="; args "${a[@]@A}"', ["declare -a a", '([1]="one" [4]="four words")']],
];

for (const [source, expected] of cases) {
  test(`assignment transform argument boundaries: ${source}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), expected);
  });
}
