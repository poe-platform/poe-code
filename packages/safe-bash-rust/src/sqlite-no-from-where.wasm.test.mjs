import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/no-from-where-cases.json" with {type: "json"};

test("Rust WASM filters SELECT without FROM", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const c of cases) {
      const result = await shell.exec(`sqlite3 :memory: <<'SQL'\n${c.sql}\nSQL`);
      assert.equal(result.exitCode, c.error ? 1 : 0, `${c.sql}: ${result.stderr}`);
      assert.equal(result.stdout, c.stdout, c.sql);
      if (c.error) assert.ok(result.stderr.includes(c.error), `${c.sql}: ${result.stderr}`);
      else assert.equal(result.stderr, "", c.sql);
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
