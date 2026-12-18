import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

// GNU Bash 5.2.21: a=(); a[-1]=new; echo published => stdout "", status 1.
test("invalid negative assignment stops the batch", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec("a=(); a[-1]=new; say published");
  assert.equal(result.stdout, "");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "shell: line 1: indexed array: index outside 0..9223372036854775807\n");
});

for (const [initial, index, contents] of [
  ["()", -1, "[]"],
  ["(keep)", -2, '["keep"]'],
] as const) test(`invalid negative assignment preserves ${initial}`, async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec(`a=${initial}; trap 'args "\${a[@]}"' EXIT; a[${index}]=new; say published`);
  assert.equal(result.stdout, contents);
  assert.equal(result.exitCode, 1);
});

test("invalid negative assignment exits only its subshell", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec('a=(keep); (a=(); a[-1]=new; say published); say "$?:${a[@]}"');
  assert.equal(result.stdout, "1:keep\n");
  assert.equal(result.exitCode, 0);
});

test("valid negative assignments update the last indexed element", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec('a=([5]=old); a[-1]=new; a[-1]+=er; args "${!a[@]}" "${a[@]}"');
  assert.equal(result.stdout, '["5","newer"]');
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});
