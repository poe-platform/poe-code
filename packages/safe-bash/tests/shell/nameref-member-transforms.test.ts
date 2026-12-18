import assert from "node:assert/strict";
import { test } from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21, LC_ALL=C. Transform a member nameref after joining its values.
for (const bounded of [false, true]) {
  test(`quoted member nameref transformation stays scalar, bounded=${bounded}`, async context => {
    const { shell, commands } = setup({ env: { LC_ALL: "C" }, ...(bounded ? { limits: { maxExpansionBytes: 1024 * 1024 } } : {}) });
    for (const command of basicCommands()) commands.register(command);
    context.after(() => shell.dispose());
    const result = await shell.exec('a=(one two); declare -n ref="a[@]"; printf "<%s>\\n" "${ref@Q}"; set -- "${ref@Q}"; args "$#" "$1" "${!ref}" "${a[@]}"');
    assert.equal(result.stdout, "<'one two'>\n" + JSON.stringify(["1", "'one two'", "a[@]", "one", "two"]));
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}

for (const [source, expected] of [
  ['a=(one two); declare -n ref="a[@]"; IFS=:; set -- "${ref@Q}"', ["'one:two'"]],
  ['a=(one two); declare -n ref="a[@]"; IFS=; set -- "${ref@Q}"', ["'one two'"]],
  ['a=(one two); declare -n ref="a[*]"; set -- "${ref@Q}"', ["'one two'"]],
  ['a=(one two); declare -n ref="a[*]"; IFS=; set -- "${ref@Q}"', ["'onetwo'"]],
  ['a=(); declare -n ref="a[@]"; set -- "${ref@Q}"', [""]],
  ['a=(""); declare -n ref="a[@]"; set -- "${ref@Q}"', ["''"]],
  ['a=([2]=one [5]=two); declare -n inner="a[@]"; declare -n ref=inner; set -- "${ref@Q}"', ["'one two'"]],
  ['a=(one two); declare -n ref="a[@]"; set -- "${ref@u}"', ["One two"]],
  ['a=(one two); declare -n ref="a[@]"; set -- "${ref@U}"', ["ONE TWO"]],
  ['a=(one two); declare -n ref="a[@]"; for i in 1 2; do value=${ref@Q}; done; set -- "$value"', ["'one two'"]],
  ['a=(one two); set -- "${a[@]@Q}"', ["'one'", "'two'"]],
  ['a=(one two); declare -n ref=a; set -- "${ref[@]@Q}"', ["'one'", "'two'"]],
] as const) {
  test(`member transformations preserve argument boundaries: ${source}`, async context => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    context.after(() => shell.dispose());
    const result = await shell.exec(`${source}; args "$#" "$@"`);
    assert.deepEqual(JSON.parse(result.stdout), [String(expected.length), ...expected]);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}
