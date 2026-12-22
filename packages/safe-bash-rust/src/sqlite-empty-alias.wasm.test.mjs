import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

test(`Rust sqlite3 preserves empty result aliases`, async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const query of [
      'SELECT 1 AS "";',
      'SELECT x AS "" FROM t;',
      'SELECT SUM(x) AS "" FROM t;',
      'SELECT ROW_NUMBER() OVER () AS "" FROM t;',
      'SELECT CAST(1 AS TEXT) AS "";',
      'INSERT INTO t VALUES(1) RETURNING x AS "";',
      'UPDATE t SET x=1 RETURNING x AS "";',
      'DELETE FROM t RETURNING x AS "";',
    ]) for (const mode of ["list", "json"]) {
      const result = await shell.exec(`sqlite3 :memory: <<'SQL'\nCREATE TABLE t(x); INSERT INTO t VALUES(1);\n.mode ${mode}\n.headers on\n${query}\nSQL`);
      const expected = mode === "list" ? "\n1\n" : query.includes("CAST") ? '[{"":"1"}]\n' : '[{"":1}]\n';
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""], query);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
