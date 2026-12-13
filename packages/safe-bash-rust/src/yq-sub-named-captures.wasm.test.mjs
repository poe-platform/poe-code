import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-yq/src/sub-named-capture-cases.json" with {type: "json"};

test("Rust yq sub capture names match native", async () => {
  const shell = new RustWasmBash({forceNative: true});
  try {
    for (const item of cases) {
      const result = await shell.exec(`yq -o=json -I=0 '${item.expression}'`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout], [item.exitCode, item.stdout], `${item.name}: ${result.stderr}`);
      assert.equal(result.stderr.startsWith("Error: "), item.exitCode !== 0, item.name);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
