import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { RustWasmBash } from "./index.js";
const cases = JSON.parse(readFileSync(new URL("../tests/fixtures/sqlite-group-order.json", import.meta.url), "utf8"));

for (const item of cases) {
  test(`native sqlite3 group traversal: ${item.name}`, async () => {
    const shell = new RustWasmBash({ cwd: "/", forceNative: true });
    try {
      const result = await shell.exec(`sqlite3 :memory: <<'SQL'\n${item.sql}\nSQL`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, item.stdout, ""]);
      assert.equal(shell._companion, null);
    } finally {
      await shell.dispose();
    }
  });
}
