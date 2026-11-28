import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

const cases = [
  ["error", null, "'error' expects 1 arg but received none"],
  ["error()", null, "'error' expects 1 arg but received none"],
  ["error([])", null, ""],
  ["error({\"a\":1})", null, ""],
  ["error(select(false))", null, "aborted"],
  ["select(false) | error(\"oops\")", null, "oops"],
  ["select(false) | error(.)", null, "aborted"],
  ["error(.)", "1.20", "1.20"],
  ["error(.)", "{}", ""],
  ["error(.)", "[]", ""],
  ["error(.)", "NULL", "NULL"],
  ["error(\"oops\")", null, "oops"],
  ["error(null)", null, "null"],
  ["error(true)", null, "true"],
  ["error(1.20)", null, "1.20"],
  ["error({})", null, "{}"],
  ["error((\"first\",\"second\"))", null, "first"],
];
for (const mode of ["eval", "eval-all"]) test(`Rust yq ${mode} error candidate messages`, async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const [expression, input, message] of cases) {
      const prefix = input === null ? "" : `printf %s '${input}' | `;
      const result = await shell.exec(`${prefix}yq ${mode} ${input === null ? "-n" : ""} -ojson -I0 '${expression}'`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "", `Error: ${message}\n`], expression);
    }
    for (const [expression, stdout] of [[ 'false and error("oops")', "false\n" ], [ 'true or error("oops")', "true\n" ], [ 'select(false) | [error("oops")]', "[]\n" ]]) {
      const result = await shell.exec(`yq ${mode} -n -ojson -I0 '${expression}'`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""], expression);
    }
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});
