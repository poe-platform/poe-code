import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2 behavior: whole-array unset fails and preserves a scalar.
for (const selector of ["@", "*"]) {
  test(`unset scalar [${selector}] preserves its value`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(`x=old; unset 'x[${selector}]'; say "$? \${x-missing}"`);
    assert.equal(result.stdout, "1 old\n");
    assert.equal(result.exitCode, 0);
    assert.ok(result.stderr.includes("not an array variable"));
    const failure = await shell.exec(`x=old; unset 'x[${selector}]'`);
    assert.equal(failure.exitCode, 1);
  });
}

for (const [source, expected] of [
  ["x=old; unset 'x[0]'", "0 missing\n"],
  ["x=old; unset 'x[1]'", "0 old\n"],
  ["unset 'x[@]'", "0 missing\n"],
  ["x=(old other); unset 'x[@]'", "0 missing\n"],
  ["x=(old other); unset 'x[*]'", "0 missing\n"],
] as const) {
  test(`unset member compatibility: ${source}`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(`${source}; say "$? \${x-missing}"`);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}
