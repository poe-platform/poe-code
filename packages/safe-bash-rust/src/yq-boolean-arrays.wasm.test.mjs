import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

test("Rust yq evaluates array predicates without a TypeScript bridge", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const [input, expression, stdout] of [
      ["[1,5]", "any_c(. > 3), all_c(. > 3)", "true\nfalse\n"],
      ["[]", "any, all, any_c(.), all_c(.)", "false\ntrue\nfalse\ntrue\n"],
      ["[1,2]", "any_c((false,true)), all_c((true,false))", "false\ntrue\n"],
      ["[1,2]", "any_c(select(false)), all_c(select(false))", "false\ntrue\n"],
      ["[{\"ok\":true},1]", "any_c(.ok)", "true\n"],
    ]) {
      const result = await shell.exec(`printf '%s' '${input}' | yq -N '${expression}'`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""], expression);
    }
    const bad = await shell.exec("printf '{}' | yq 'any_c(.)'");
    assert.deepEqual([bad.exitCode, bad.stdout, bad.stderr], [1, "", "Error: any only supports arrays, was !!map\n"]);
    const missing = await shell.exec("printf '[]' | yq 'all_c'");
    assert.deepEqual([missing.exitCode, missing.stdout, missing.stderr], [1, "", "Error: 'all_c' expects 1 arg but received none\n"]);
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
