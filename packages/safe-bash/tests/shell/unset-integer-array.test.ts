import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.3 results: removing the binding clears its attributes;
// removing members keeps the integer array declaration.
for (const [target, declaration] of [
  ["x", 'declare -- x="2+3"\n'],
  ["x[@]", 'declare -ai x=([0]="5")\n'],
  ["x[*]", 'declare -ai x=([0]="5")\n'],
  ["x[0]", 'declare -ai x=([0]="5" [1]="20")\n'],
] as const) {
  for (const local of [false, true]) {
    test(`unset ${target} ${local ? "in a function" : "at top level"} preserves the remaining binding's attributes`, async t => {
      const { shell } = setup();
      t.after(() => shell.dispose());
      const source = `declare -ai x=(12 20); unset '${target}'; x=2+3; declare -p x`;
      const result = await shell.exec(local
        ? `declare -ai x=(30 40); run() { ${source}; }; run; declare -p x`
        : source);
      assert.equal(result.stdout, declaration + (local ? 'declare -ai x=([0]="30" [1]="40")\n' : ""));
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
    });
  }
}
