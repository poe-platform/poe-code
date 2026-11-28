import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

test("Rust yq separates input documents rather than individual results", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const [script, stdout] of [
      ["printf '[true, false]' | yq 'any, all'", "true\nfalse\n"],
      ["printf 'a: 1\\n---\\na: 2\\n' | yq '.a, .a'", "1\n1\n---\n2\n2\n"],
      ["printf 'a: 1\\n---\\na: 2\\n' | yq -N '.a, .a'", "1\n1\n2\n2\n"],
    ]) {
      const result = await shell.exec(script);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""]);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
