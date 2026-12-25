import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

// Recorded GNU Bash expectations; no reference processes run in this suite.
for (const operator of ["+", ":+"]) {
  for (const [initialize, operand, expected] of [
    ["unset a", '"${a[@]OPx}"', []],
    ["a=()", '"${a[@]OPx}"', []],
    ["declare -A a=()", '"${a[@]OPx}"', []],
    ["a=()", '"pre${a[@]OPx}post"', ["prepost"]],
    ["a=()", '"""${a[@]OPx}"', [""]],
    ["a=()", '"${a[@]OPx}"""', [""]],
    ["a=()", '"${a[*]OPx}"', [""]],
    ["unset a", '"${aOPx}"', [""]],
    ["a=(value)", '"${a[@]OPx}"', ["x"]],
    ["a=([8]=value)", '"${a[@]OPx}"', ["x"]],
    ['a=("")', '"${a[@]OPx}"', [operator === "+" ? "x" : ""]],
    ["a=(one two)", '"${a[@]OPx}"', ["x"]],
    ["a=()", '"${a[@]OP${bad:?wrong}}"', []],
    ["unset u; a=()", '${u:-"${a[@]}"}', []],
  ] as const) {
    const source = `${initialize}; set -- ${operand.replace("OP", operator)}; args "$@"`;
    test(`whole-array alternate field presence: ${source}`, async t => {
      const { shell } = setup();
      t.after(() => shell.dispose());
      const result = await shell.exec(source);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), expected);
    });
  }
}
