import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";
import { readFileSync } from "node:fs";
const cases = JSON.parse(readFileSync(new URL("../tests/fixtures/sqlite-format-strings.json", import.meta.url), "utf8"));

test("Rust sqlite format strings preserves bytes and type", async () => {
  const shell = new RustWasmBash({ cwd: "/", forceNative: true });
  try {
    for (const c of cases) {
      const result = await shell.exec("sqlite3 :memory:", { stdin: c.input });
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, c.stdout, ""], c.name);
    }
    assert.equal(shell._companion, null);
    for (const spec of ["s", "q", "Q", "w"]) await assert.rejects(shell.exec("sqlite3 :memory:", {
      stdin: `SELECT printf('%1000000000${spec}','x');`,
      limits: {maxMemoryBytes: 4096},
    }), {name: "ShellLimitError", limit: "maxMemoryBytes"});
  } finally {
    await shell.dispose();
  }
});
