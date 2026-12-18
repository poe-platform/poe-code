import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21 controls with LC_ALL=C.
const cases: readonly [string, string, string, string[]][] = [
  ["a=(alpha beta gamma)", "${a[1]@A}", "declare -a a='beta'", ["1", "0", "beta"]],
  ["declare -A a=([first]=alpha [second]=beta)", "${a[second]@A}", "declare -A a='beta'", ["1", "0", "beta"]],
  ["a=(alpha beta gamma)", "${a[-1]@A}", "declare -a a='gamma'", ["1", "0", "gamma"]],
  ["a=(alpha beta gamma)", "${a@A}", "declare -a a='alpha'", ["1", "0", "alpha"]],
  ["declare -A a=([first]=alpha [0]=zero)", "${a@A}", "declare -A a='zero'", ["1", "0", "zero"]],
  ["a=(alpha beta gamma)", "${a[9]@A}", "declare -a a", ["0"]],
  ["declare -A a=([first]=alpha)", "${a[missing]@A}", "declare -A a", ["0"]],
  ['declare -ax a=(alpha "")', "${a[1]@A}", "declare -ax a=''", ["1", "0", ""]],
];

for (const [declaration, expansion, expectedDeclaration, expectedState] of cases) {
  test(`assignment transform selects one array value: ${declaration}; ${expansion}`, async context => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    context.after(() => shell.dispose());
    const result = await shell.exec(`${declaration}; s=${expansion}; unset a; eval "$s"; args "$s" "${"$"}{#a[@]}" "${"$"}{!a[@]}" "${"$"}{a[@]}"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), [expectedDeclaration, ...expectedState]);
  });
}

test("assignment transform restores only the selected value", async context => {
  const { shell } = setup({ env: { LC_ALL: "C" } });
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.register(command);
  const result = await shell.exec('a=(alpha beta gamma); s=${a[1]@A}; unset a; eval "$s"; echo "${#a[@]} ${a[@]}"');
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["1 beta\n", "", 0]);
});

test("assignment transform evaluates the selected index once", async context => {
  const { shell } = setup({ env: { LC_ALL: "C" } });
  context.after(() => shell.dispose());
  const result = await shell.exec('a=(alpha beta gamma); i=1; args "${a[i++]@A}" "$i"');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), ["declare -a a='beta'", "2"]);
});
