import assert from "node:assert/strict";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

test("Rust jq rejects repeated module name components and preserves directory lookup", async () => {
  const shell = createRustWasmBash({
    forceNative: true,
    files: {
      "/tests/modules/b/b.jq": 'def a: "b"; def b: "c";',
      "/tests/modules/c/d.jq": 'def meh: "meh";',
    },
  });
  try {
    // Recorded jq 1.8.2 results; no reference executable or JS handlers.
    for (const [filter, code, stdout, stderr] of [
      ['import "b/b" as m; [m::a,m::b]', 3, "", "jq: error: module names must not have equal consecutive components: b/b\n\njq: 1 compile error\n"],
      ['import "b" as m; [m::a,m::b]', 0, '["b","c"]\n', ""],
      ['import "c/d" as m; m::meh', 0, '"meh"\n', ""],
    ]) {
      const result = await shell.exec(`jq -L /tests/modules -c '${filter}'`, { stdin: "null" });
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [code, stdout, stderr], filter);
      assert.equal(shell._companion, null);
    }
  } finally {
    await shell.dispose();
  }
});
