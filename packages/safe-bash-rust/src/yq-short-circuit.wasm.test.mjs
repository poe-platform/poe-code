import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

test("Rust yq short-circuits logical expressions without a TypeScript bridge", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const [expression, stdout] of [
      ["false and (1 + {})", "false\nfalse\n"],
      ["true or (1 + {})", "true\ntrue\n"],
      [". and (true,false)", "false\ntrue\ntrue\nfalse\nfalse\n"],
      ["(. and true) | documentIndex", "0\n0\n0\n"],
      ["$missing or $missing", "false\n"],
    ]) {
      const result = await shell.exec(`printf 'false\\n---\\ntrue\\n' | yq ea -ojson -I0 '${expression}'`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""], expression);
    }
    const result = await shell.exec("printf 'false\\n---\\ntrue\\n---\\nfalse\\n' | yq -ojson -I0 '(. and true), documentIndex'");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "false\n0\ntrue\n1\nfalse\n2\n", ""]);
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
