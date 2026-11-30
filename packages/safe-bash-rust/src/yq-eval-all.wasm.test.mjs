import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";

test("Rust yq eval-all preserves sequence context without a TypeScript bridge", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const [expression, stdout] of [
      [".a, .b", "1\n2\n10\n20\n"],
      ["[.a, .b]", "[1,10,2,20]\n"],
      [".a | [.]", "[1]\n[2]\n"],
      ["[documentIndex, .a]", "[0,1,1,2]\n"],
      ["[.a | [.]]", "[[1],[2]]\n"],
      ["select(documentIndex == 1) | .a, .b", "2\n10\n20\n"],
      [".a + .b", "11\n21\n12\n22\n"],
      [".a + 1", "2\n2\n3\n3\n"],
      [".a + 1 + 2", "4\n4\n4\n4\n5\n5\n5\n5\n"],
      [".a * 2 + 3", "5\n5\n5\n5\n10\n10\n10\n10\n"],
      [".a | . + 1 + 2", "4\n5\n"],
      [".a as $x | .b + $x", "11\n21\n12\n22\n"],
      [".a as $x | [$x]", "[1,1]\n[2,2]\n"],
      [".a as $x | select(false) | $x", "1\n2\n"],
      ["(.a,.b) | . as $x | . + $x", "2\n4\n20\n40\n"],
    ]) {
      const result = await shell.exec(`printf 'a: 1\\nb: 10\\n---\\na: 2\\nb: 20\\n' | yq ea -ojson -I0 '${expression}'`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""], expression);
    }
    for (const [script, stdout] of [
      ["printf '[true, false]' | yq ea 'any, all'", "true\nfalse\n"],
      ["printf 'a: 1\\n---\\na: 2\\n' | yq ea '.a, .a'", "1\n---\n2\n---\n1\n---\n2\n"],
      ["printf 'a: 1\\n---\\na: 2\\n' | yq ea '.a | [.]'", "- 1\n---\n- 2\n"],
      ["printf 'a: 1\\n---\\na: 2\\n' | yq ea -N '.a, .a'", "1\n2\n1\n2\n"],
      ["printf 'a: 2\\nb: 3\\n' | yq ea '.a as $x | .b + $x'", "5\n"],
      ["printf 'a: 1\\n---\\na: 2\\n' | yq '.a | [.]'", "- 1\n---\n- 2\n"],
      ["printf 'a: 1\\n---\\na: 2\\n' | yq '.a as $x | [$x]'", "- 1\n- 2\n"],
      ["printf 'a: 1\\n---\\na: 2\\n' | yq 'documentIndex'", "0\n1\n"],
    ]) {
      const result = await shell.exec(script);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""], script);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
