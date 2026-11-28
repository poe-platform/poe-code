import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";

test("Rust yq preserves empty variable results without a TypeScript bridge", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    const documents = '{"a":1,"b":10}\n{"a":2,"b":20}\n';
    for (const [expression, evaluated, all] of [
      ["$missing", "", ""],
      ["[$missing]", "[]\n[]\n", "[]\n"],
      [".a = $missing", documents, documents],
      [".a |= $missing", documents, documents],
      [".a + $missing", "1\n2\n", "1\n2\n"],
      ["$missing == $missing", "true\ntrue\n", "true\n"],
      ["$missing and true", "false\nfalse\n", "false\n"],
      ["true or $missing", "true\ntrue\n", "true\ntrue\n"],
      [".a as $x | .b, $x", "10\n20\n", "10\n20\n10\n20\n"],
      ["map($missing)", "[]\n[]\n", "[]\n[]\n"],
    ]) {
      for (const [mode, stdout] of [["eval", evaluated], ["eval-all", all]]) {
        const result = await shell.exec(`printf '${documents}' | yq ${mode} -pjson -ojson -I0 '${expression}'`);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""], `${mode} ${expression}`);
      }
    }
    const result = await shell.exec("printf 'a: 1\\n' | yq -e '$missing'");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "", "Error: no matches found\n"]);
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
