import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../tests/fixtures/yq-security.json" with {type: "json"};

test("Rust yq validates disabled operations before execution", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    await shell.exec("export YQ_PARITY_VALUE=7");
    for (const item of cases) {
      const entries = (await shell.exec("ls -A /")).stdout;
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`yq ${args}`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], args);
      for (const [path, content] of Object.entries(item.files ?? {})) {
        assert.equal((await shell.exec(`cat '/${path}'`)).stdout, content, args);
      }
      if (item.exitCode !== 0) assert.equal((await shell.exec("ls -A /")).stdout, entries, args);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
