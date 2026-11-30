import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-yq/src/capture-group-cases.json" with {type: "json"};

test("native WASM yq preserves all capture groups", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const item of cases) {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`yq ${args}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], item.name);
    }
    for (const [expression, stdout] of [
      ['capture("(a)(b)")', '{}\n'],
      ['capture("(a)(?<last>b)")', '{"last":"b"}\n'],
      ['sub("(a)(?<last>b)"; .last)', '"b"\n'],
    ]) {
      const result = await shell.exec(`jq -c '${expression}'`, {stdin: '"ab"'});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""], expression);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
