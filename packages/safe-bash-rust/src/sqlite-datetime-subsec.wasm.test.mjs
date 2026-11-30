import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "../dist/index.js";
import cases from "../../safe-bash-command-sqlite3/src/datetime-subsec-cases.json" with { type: "json" };

test("public WASM sqlite3 preserves subsecond dates", async () => {
  const shell = new RustWasmBash({ cwd: "/", forceNative: true });
  try {
    for (const item of cases) {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`sqlite3 ${args}`, { stdin: item.input });
      assert.deepEqual(
        [result.exitCode, result.stdout, result.stderr],
        [item.exitCode, item.stdout, item.stderr],
        item.name
      );
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
