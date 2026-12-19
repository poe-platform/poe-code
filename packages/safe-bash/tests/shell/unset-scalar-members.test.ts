import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2 behavior: only a zero subscript can unset a scalar.
for (const selector of ["@", "*", "-1", "-2", "1", "2", "1 - 2", "1 + 1"]) {
  test(`unset scalar [${selector}] preserves its value`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(`x=old; unset 'x[${selector}]'; say "$? \${x-missing}"`);
    assert.equal(result.stdout, "1 old\n");
    assert.equal(result.exitCode, 0);
    assert.ok(result.stderr.includes("unset: x: not an array variable"));
    const failure = await shell.exec(`x=old; unset 'x[${selector}]'`);
    assert.equal(failure.exitCode, 1);
  });
}

for (const [source, expected] of [
  ["x=old; unset 'x[0]'", "0 missing\n"],
  ["x=old; unset 'x[-0]'", "0 missing\n"],
  ["x=old; unset 'x[1 - 1]'", "0 missing\n"],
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

test("failed scalar unset takes the rejection branch and preserves the value", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec('record=keep; if unset \'record[-1]\'; then say committed; else say rejected; fi; say "${record-missing}"');
  assert.equal(result.stdout, "rejected\nkeep\n");
  assert.equal(result.exitCode, 0);
  assert.ok(result.stderr.includes("unset: record: not an array variable"));
});

for (const [declaration, keys] of [["x=(old other)", "0"], ["x=([2]=old [5]=other)", "2"]]) {
  test(`negative unset subscripts remain relative to arrays: ${declaration}`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(`${declaration}; unset 'x[-1]'; say "$? \${!x[@]}: \${x[@]}"`);
    assert.equal(result.stdout, `0 ${keys}: old\n`);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}
