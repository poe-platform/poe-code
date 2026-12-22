import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "../dist/index.js";
import cases from "../../safe-bash-command-sqlite3/src/char-bytes-cases.json" with { type: "json" };

test(`Rust public sqlite char preserves TEXT bytes`, async () => {
  const shell = new RustWasmBash({ cwd: "/", forceNative: true });
  try {
    for (const [index, item] of cases.entries()) {
      const expected = `text|${item.hex}|blob|${item.hex}\n`;
      const query = "SELECT typeof(v),hex(v),typeof(CAST(v AS BLOB)),hex(CAST(v AS BLOB)) FROM t;";
      for (const sql of [
        `SELECT typeof(${item.expression}),hex(${item.expression}),typeof(CAST(${item.expression} AS BLOB)),hex(CAST(${item.expression} AS BLOB));`,
        `CREATE TABLE t(v TEXT); INSERT INTO t VALUES(${item.expression}); ${query}`,
        query,
      ]) {
        const result = await shell.exec(`sqlite3 /char${index}.db`, { stdin: sql });
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""], item.name);
      }
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
