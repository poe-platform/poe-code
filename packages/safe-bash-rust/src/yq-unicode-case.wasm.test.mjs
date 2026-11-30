import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "../dist/index.js";
import cases from "../../safe-bash-command-yq/src/unicode-case-cases.json" with {type: "json"};

test("public WASM yq uses simple Unicode casing", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const item of cases) {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`yq ${args}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], item.name);
    }
    const jq = await shell.exec(`jq -cn '"aΣΟΣİß" | ascii_upcase, ascii_downcase'`);
    assert.deepEqual([jq.exitCode, jq.stdout, jq.stderr], [0, '"AΣΟΣİß"\n"aΣΟΣİß"\n', ""]);
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
