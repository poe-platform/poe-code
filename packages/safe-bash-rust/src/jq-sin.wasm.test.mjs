import assert from "node:assert/strict";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

test("Rust jq sin preserves numeric semantics and catchable errors without a companion", async () => {
  const shell = createRustWasmBash({cwd: "/", forceNative: true});
  try {
    // Zero reproduces jq 1.8.2; additional controls were recorded with jq 1.7.
    // Tests never invoke the reference executable.
    for (const [input, filter, status, stdout, stderr] of [
      ["0", "sin", 0, "0\n", ""],
      ["[0,-0,1,-1,3.141592653589793,1e300,1e-300]", "map(sin)", 0, "[0,-0,0.8414709848078965,-0.8414709848078965,1.2246467991473532e-16,-0.8178819121159085,1e-300]\n", ""],
      ["null", "[nan,infinite,-infinite] | map(sin)", 0, "[null,null,null]\n", ""],
      ["null", "def apply(f): f; [apply((0,1,-1)|sin)]", 0, "[0,0.8414709848078965,-0.8414709848078965]\n", ""],
      ["null", 'first((0,error("later")) | sin)', 0, "0\n", ""],
      ['[0,"x",0]', "map(sin?)", 0, "[0,0]\n", ""],
      ['"x"', "try sin catch .", 0, '"string (\\"x\\") number required"\n', ""],
      ['[0,"x",0]', ".[] | sin", 5, "0\n", 'jq: error (at <stdin>:0): string ("x") number required\n'],
    ]) {
      const result = await shell.exec(`jq -c '${filter}'`, {stdin: input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [status, stdout, stderr], filter);
      assert.equal(shell._companion, null);
    }
  } finally {await shell.dispose();}
});

test("Rust jq sin cannot catch stream budget exhaustion", async () => {
  const shell = createRustWasmBash({cwd: "/", forceNative: true, limits: {maxLoopIterations: 3}});
  try {
    const result = await shell.exec("jq -nc 'try (0 | while(true; .) | sin) catch 42'");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [5, "0\n0\n0\n0\n", "jq: maxLoopIterations limit exceeded\n"]);
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
