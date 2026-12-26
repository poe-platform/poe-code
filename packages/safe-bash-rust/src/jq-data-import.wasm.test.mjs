import assert from "node:assert/strict";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

test("Rust jq imports JSON data without a companion", async () => {
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true });
  try {
    const setup = await shell.exec(`mkdir -p /tests/modules;
      printf '%s' '{"this":"is a test","that":"is too"}' > /tests/modules/data.json`);
    assert.deepEqual([setup.exitCode, setup.stderr], [0, ""]);
    // Recorded jq 1.8.2 output; no reference binary is needed at test time.
    for (const filter of ['import "data" as $d; $d', 'import "data" as $d; $d::d']) {
      const result = await shell.exec(`printf null | jq -L /tests/modules -c '${filter}'`);
      assert.deepEqual(
        [result.exitCode, result.stdout, result.stderr],
        [0, '[{"this":"is a test","that":"is too"}]\n', ""],
        filter,
      );
      assert.equal(shell._companion, null);
    }
  } finally {
    await shell.dispose();
  }
});
