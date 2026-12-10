import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/recursive-limit-cases.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} SQLite recursive LIMIT applies to the full result`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const c of cases) {
      const result = await shell.exec(`sqlite3 :memory: <<'SQL'\n${c.script}SQL`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, c.stdout, ""], c.name);
    }
    const created = await shell.exec("sqlite3 /db 'CREATE VIEW v AS WITH RECURSIVE t(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM t LIMIT 2 OFFSET 3) SELECT n FROM t; SELECT * FROM v; SELECT * FROM v;'");
    assert.deepEqual([created.exitCode, created.stdout, created.stderr], [0, "4\n5\n4\n5\n", ""]);
    const reopened = await shell.exec("sqlite3 /db 'SELECT * FROM v;'");
    assert.deepEqual([reopened.exitCode, reopened.stdout, reopened.stderr], [0, "4\n5\n", ""]);
    const invalid = await shell.exec("sqlite3 :memory:", {stdin: "WITH RECURSIVE t(n) AS (SELECT 1 UNION ALL SELECT missing FROM t LIMIT 0) SELECT n FROM t;"});
    assert.equal(invalid.exitCode, 1);
    assert.match(invalid.stderr, /no such column/);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
