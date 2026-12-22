import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "../dist/index.js";
import { readFileSync } from "node:fs";
// Expected output captured from native SQLite 3.43.2.
const cases = JSON.parse(readFileSync(new URL("../tests/fixtures/sqlite-hex-text.json", import.meta.url), "utf8"));

test(`Rust sqlite hex preserves text bytes and SQL types`, async () => {
  const shell = new RustWasmBash({ cwd: "/", forceNative: true });
  try {
    for (const c of cases) {
      const result = await shell.exec("sqlite3 :memory:", { stdin: c.input });
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, c.stdout, ""], c.name);
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
