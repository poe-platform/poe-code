import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { printfCommand } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21 results with LC_ALL=C.
test("unquoted star substitution with empty IFS preserves fields and positional state", async context => {
  const { shell, fs } = setup({ env: { LC_ALL: "C" } });
  context.after(() => shell.dispose());
  shell.register(printfCommand);
  const result = await shell.exec("set -- a b; IFS=; printf '<%s>\\n' ${*//a/x} && args \"$#\" \"$@\" > /state");
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["<x>\n<b>\n", "", 0]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/state")), '["2","a","b"]');
});

for (const [source, expected] of [
  ['set -- aba cab; IFS=; args ${*/a/x} ${*//a/x} ${*/#a/x} ${*/%a/x}', ["xba", "cxb", "xbx", "cxb", "xba", "cab", "abx", "cab"]],
  ['set -- a b; IFS=; value=${*//a/x}; args "${*//a/x}" "$value"', ["xb", "xb"]],
  ['set -- a b; IFS=:; args ${*//a/x}', ["x", "b"]],
  ['set -- "" a "" b ""; IFS=; args pre${*//a/}post', ["pre", "b", "post"]],
  ['set -- "a a" b; IFS=; args ${*//a/x}', ["x x", "b"]],
  ['set --; IFS=; args pre${*//a/x}post', ["prepost"]],
] as const) {
  test(`star substitution: ${source}`, async context => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    context.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [JSON.stringify(expected), "", 0]);
  });
}
