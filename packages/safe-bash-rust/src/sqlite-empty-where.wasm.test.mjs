import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/empty-where-cases.json" with { type: "json" };

for (const runtime of ["TypeScript", "Rust"]) {
  test(`${runtime} rejects empty WHERE and stops later writes under -bail`, async () => {
    let shell;
    if (runtime === "Rust") shell = new RustWasmBash({ cwd: "/", forceNative: true });
    else {
      const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
      shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
    }
    try {
      const setup = await shell.exec("sqlite3 /test.db 'CREATE TABLE t(n); INSERT INTO t VALUES(7); CREATE TABLE e(n);'");
      assert.deepEqual([setup.exitCode, setup.stdout, setup.stderr], [0, "", ""]);
      for (const sql of cases) {
        for (const input of [
          `sqlite3 -bail /test.db <<'SQL'\n${sql}\nINSERT INTO t VALUES(9);\nSQL`,
          `sqlite3 -bail /test.db '${sql} INSERT INTO t VALUES(9);'`
        ]) {
          const result = await shell.exec(input);
          assert.equal(result.exitCode, 1, input);
          assert.equal(result.stdout, "", input);
          assert.match(result.stderr, /syntax error|incomplete input/, input);
          const rows = await shell.exec("sqlite3 /test.db 'SELECT n FROM t;'");
          assert.deepEqual([rows.exitCode, rows.stdout, rows.stderr], [0, "7\n", ""], input);
        }
      }
      const valid = await shell.exec("sqlite3 /test.db <<'SQL'\nSELECT 'WHERE'; SELECT 'inside WHERE text' FROM t; SELECT n FROM t;\nSQL");
      assert.deepEqual([valid.exitCode, valid.stdout, valid.stderr], [0, "WHERE\ninside WHERE text\n7\n", ""]);
      const quotedPredicate = await shell.exec("sqlite3 /test.db <<'SQL'\nSELECT n FROM t WHERE ' WHERE ORDER BY LIMIT ' = ' WHERE ORDER BY LIMIT ' ORDER BY n LIMIT 1;\nSQL");
      assert.deepEqual([quotedPredicate.exitCode, quotedPredicate.stdout, quotedPredicate.stderr], [0, "7\n", ""]);
      if (runtime === "Rust") assert.equal(shell._companion, null);
    } finally {
      await shell.dispose();
    }
  });
}
