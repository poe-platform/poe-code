import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";

const cases = JSON.parse(await readFile(new URL("../tests/fixtures/yq-assignment-stream.json", import.meta.url), "utf8"));

test("Rust yq emits completed assignments once", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const item of cases) for (const mode of ["eval", "eval-all"]) {
      const result = await shell.exec(`yq ${mode} '${item.expression}'`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, item.stdout, ""], `${mode} ${item.expression}`);
    }
    assert.equal((await shell.exec("printf 'a: 0\\n' > /input.yml")).exitCode, 0);
    for (const command of [
      "yq -i '.a = (1,2)' /input.yml; cat /input.yml",
      "yq -s '$index' '.a = (1,2)' /input.yml; cat /0.yml",
    ]) {
      const result = await shell.exec(command);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "a: 2\n", ""]);
    }
    assert.notEqual((await shell.exec("cat /1.yml")).exitCode, 0);
    for (const [expression, expected] of [
      [".a = (1,2)", '{"a":1}\n{"a":2}\n'],
      [".a |= (1,2)", '{"a":1}\n'],
      [".a = empty", ""],
      [".a |= empty", "{}\n"],
    ]) {
      const result = await shell.exec(`jq -c '${expression}'`, {stdin: '{"a":0}'});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""], expression);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
