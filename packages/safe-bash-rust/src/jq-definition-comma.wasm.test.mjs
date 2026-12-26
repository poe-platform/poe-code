import assert from "node:assert/strict";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

test("Rust jq retains definitions across comma continuations without fallback", async () => {
  const shell = await createRustWasmBash({ forceNative: true });
  try {
    // Recorded jq 1.8.2 expectations; no reference process runs here.
    for (const [filter, stdout] of [
      ["def f:1; def g:f, def f:2; def g:3; f, def f:g; f,g; g", "1\n2\n3\n3\n"],
      ["def f:1; def g:f, def f:2; f; g", "1\n2\n"],
      ["def f:1; (f, def f:2; f,f),f", "1\n2\n2\n1\n"],
    ]) {
      const result = await shell.exec(`jq -c '${filter}' <<<'null'`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""], filter);
      assert.equal(shell._companion, null);
    }
    const result = await shell.exec("jq -nc '1, def f:f; try f catch 42'");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [5, "1\n", "jq: maxDepth limit exceeded\n"]);
    assert.equal(shell._companion, null);
    assert.equal((await shell.exec("echo ok")).stdout, "ok\n");
  } finally {
    await shell.dispose();
  }
});
