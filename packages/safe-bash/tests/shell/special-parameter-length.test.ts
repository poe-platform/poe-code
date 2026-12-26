import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

const cases: readonly [string, string, string[]][] = [
  ["empty positional count", 'set --; args "${##}" "${#}"', ["1", "0"]],
  ["two-digit positional count", 'set -- a b c d e f g h i j; args "${##}" "${#}"', ["2", "10"]],
  ["zero status", 'status 0; args "${#?}" "$?"', ["1", "0"]],
  ["nonzero status", 'status 1; args "${#?}" "$?"', ["1", "1"]],
  ["three-digit status", 'status 127; args "${#?}" "$?"', ["3", "127"]],
  ["process identifier", 'pid=$$; args "${#$}" "${#pid}"', ["1", "1"]],
  ["default flags", 'flags=$-; args "${#-}" "${#flags}"', ["2", "2"]],
  ["modified flags", 'set -efu; flags=$-; args "${#-}" "${#flags}"; set +efu', ["5", "5"]],
  ["disabled flags", 'set +hB; flags=$-; args "${#-}" "${#flags}"', ["0", "0"]],
  ["script name", 'args "${#0}" "$0"', ["12", "virtual-bash"]],
  ["ordinary and positional values", 'value=héllo; set -- "two words"; args "${#value}" "${#1}"', ["5", "9"]],
  ["indirect expansion", 'value=hello; name=value; set -- first last; args "${!name}" "${#name}" "${!#}" "${##}"', ["hello", "5", "last", "1"]],
  ["count default and pattern operators", 'set -- a b c; args "${#-fallback}" "${##3}"', ["3", ""]],
];

for (const [name, source, expected] of cases) {
  for (const repeat of [false, true]) {
    test(`special parameter length: ${name}${repeat ? " in a loop" : ""}`, async context => {
      const { shell } = setup({ env: { LC_ALL: "C.UTF-8" } });
      context.after(() => shell.dispose());
      const result = await shell.exec(repeat ? `for iteration in 1 2; do ${source}; done` : source);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, JSON.stringify(expected).repeat(repeat ? 2 : 1));
    });
  }
}

test("special parameter lengths in assignments", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec('for iteration in 1 2; do status 127; length=${#?}; args "$length"; done');
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ['["3"]["3"]', "", 0]);
});
