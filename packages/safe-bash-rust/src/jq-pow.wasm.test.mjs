import assert from "node:assert/strict";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

test("Rust jq pow preserves numbers, argument streams and catchable errors without a companion", async () => {
  const shell = createRustWasmBash({cwd: "/", forceNative: true});
  try {
    // Recorded jq 1.7 controls; tests never invoke the reference executable.
    for (const [filter, status, stdout, stderr] of [
      ["pow(2;3)", 0, "8\n", ""],
      ["[pow(2,3;2,3)]", 0, "[4,9,8,27]\n", ""],
      ["[pow(9;0.5),pow(-2;0.5),pow(-0;3),pow(nan;0)]", 0, "[3,null,-0,1]\n", ""],
      ['first(pow(2;(3,error("later"))))', 0, "8\n", ""],
      ['try pow(2;"x") catch .', 0, '"string (\\"x\\") number required"\n', ""],
      ['pow(2,"x";3)', 5, "8\n", 'jq: error (at <stdin>:0): string ("x") number required\n'],
    ]) {
      const result = await shell.exec(`printf null | jq -c '${filter}'`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [status, stdout, stderr], filter);
      assert.equal(shell._companion, null);
    }
  } finally {await shell.dispose();}
});
