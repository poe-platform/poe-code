import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 preserves empty result aliases`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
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
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
