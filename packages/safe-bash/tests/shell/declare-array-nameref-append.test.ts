import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

// Recorded GNU Bash behavior with LC_ALL=C.
for (const [source, expected] of [
  ['declare -ai totals=(10 20); declare -n r=totals; declare r+=2', ["12", "20"]],
  ['declare -a totals=(prefix tail); declare -n r=totals; declare r+=suffix', ["prefixsuffix", "tail"]],
  ['declare -Ai totals=([0]=10 [1]=20); declare -n r=totals; declare r+=2', ["12", "20"]],
  ['declare -A totals=([0]=prefix [1]=tail); declare -n r=totals; declare r+=suffix', ["prefixsuffix", "tail"]],
  ['declare -ai totals=(10 20); declare -n r=totals; r+=2', ["12", "20"]],
  ['declare -ai totals=(10 20); declare -n r=totals[0]; declare r+=2', ["12", "20"]],
  ['declare -ai totals=(10 20); declare -n r=totals; declare totals+=2', ["12", "20"]],
  ['declare -ai totals=(10 20); declare -n r=totals; declare -n next=r; declare next+=2', ["12", "20"]],
  ['declare -ai totals=([1]=20); declare -n r=totals; declare r+=2', ["2", "20"]],
  ['declare -ai totals=(10 20); declare -n r=totals; export r+=2', ["12", "20"]],
  ['declare -a totals=(prefix tail); declare -n r=totals; readonly r+=suffix', ["prefixsuffix", "tail"]],
] as const) {
  test(`array nameref scalar append: ${source}`, async context => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    context.after(() => shell.dispose());
    const result = await shell.exec(`${source}; status=$?; args "\${totals[0]}" "\${totals[1]}"; exit "$status"`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), expected);
  });
}
