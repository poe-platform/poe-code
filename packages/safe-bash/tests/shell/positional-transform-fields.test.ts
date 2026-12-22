import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

// Recorded GNU Bash output: non-whitespace IFS separators retain empty middle fields.
const cases: readonly [string, string[]][] = [
  ['set -- alpha "" beta; IFS=:; out=(${@@U}); args "${#out[@]}" "${out[@]}"', ["3", "ALPHA", "", "BETA"]],
  ['set -- ALPHA "" BETA; IFS=:; args ${@@L}', ["alpha", "", "beta"]],
  ['set -- alpha "" beta; IFS=:; args ${@@u}', ["Alpha", "", "Beta"]],
  ['set -- alpha "" beta; IFS=:; args ${@^^}', ["ALPHA", "", "BETA"]],
  ['set -- alpha "" beta; IFS=:; args $@', ["alpha", "", "beta"]],
  ['set -- alpha "" beta; IFS=:; args "${@@U}"', ["ALPHA", "", "BETA"]],
  ['set -- "" alpha "" beta ""; IFS=:; args ${@@U}', ["", "ALPHA", "", "BETA"]],
  ['set -- "alpha:" "" ":beta"; IFS=:; args ${@@U}', ["ALPHA", "", "", "", "BETA"]],
  ['set -- "alpha beta" "" gamma; IFS=:; args ${@@U}', ["ALPHA BETA", "", "GAMMA"]],
  ['set -- "alpha beta" "" gamma; unset IFS; args ${@@U}', ["ALPHA", "BETA", "GAMMA"]],
  ['set -- "ALPHA BETA" "" GAMMA; unset IFS; args ${@@L}', ["alpha", "beta", "gamma"]],
  ['set -- "alpha beta" "" gamma; IFS=; args ${@@U}', ["ALPHA BETA", "GAMMA"]],
  ['set --; IFS=:; args ${@@U}', []],
  ['values=(alpha "" beta); IFS=:; args ${values[@]@U}', ["ALPHA", "", "BETA"]],
  ['values=(ALPHA "" BETA); IFS=:; args ${values[@]@L}', ["alpha", "", "beta"]],
];

for (const [source, expected] of cases) {
  test(`transformed member field splitting: ${source}`, async context => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    context.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.deepEqual([result.exitCode, result.stderr], [0, ""]);
    assert.deepEqual(JSON.parse(result.stdout), expected);
  });
}
