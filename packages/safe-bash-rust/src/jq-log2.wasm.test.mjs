import assert from "node:assert/strict";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

test("Rust jq log2 preserves numeric semantics and catchable errors without a companion", async () => {
  const shell = createRustWasmBash({cwd: "/", forceNative: true});
  try {
    // Recorded jq 1.7 controls; tests never invoke the reference executable.
    for (const [input, filter, status, stdout, stderr] of [
      ["8", "log2", 0, "3\n", ""],
      ["[1,2,8,0.5,3,1e300,1e-300]", "map(log2)", 0, "[0,1,3,-1,1.584962500721156,996.5784284662087,-996.5784284662087]\n", ""],
      ["[0,-0,-1]", "map(log2)", 0, "[-1.7976931348623157e+308,-1.7976931348623157e+308,null]\n", ""],
      ["null", "[nan,infinite,-infinite] | map(log2)", 0, "[null,1.7976931348623157e+308,null]\n", ""],
      ["null", "def apply(f): f; [apply((1,2,8)|log2)]", 0, "[0,1,3]\n", ""],
      ["null", 'first((8,error("later")) | log2)', 0, "3\n", ""],
      ['[1,"x",8]', "map(log2?)", 0, "[0,3]\n", ""],
      ['"x"', "try log2 catch .", 0, '"string (\\"x\\") number required"\n', ""],
      ['[1,"x",8]', ".[] | log2", 5, "0\n", 'jq: error (at <stdin>:0): string ("x") number required\n'],
    ]) {
      const result = await shell.exec(`jq -c '${filter}'`, {stdin: input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [status, stdout, stderr], filter);
      assert.equal(shell._companion, null);
    }
  } finally {await shell.dispose();}
});

test("Rust jq log2 cannot catch stream budget exhaustion", async () => {
  const shell = createRustWasmBash({cwd: "/", forceNative: true, limits: {maxLoopIterations: 3}});
  try {
    const result = await shell.exec("jq -nc 'try (8 | while(true; .) | log2) catch 42'");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [5, "3\n3\n3\n3\n", "jq: maxLoopIterations limit exceeded\n"]);
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
