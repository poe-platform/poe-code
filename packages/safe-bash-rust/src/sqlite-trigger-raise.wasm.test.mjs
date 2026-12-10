import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 preserves trigger RAISE effects after reopen`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const action of ["ABORT", "FAIL", "IGNORE"]) for (const timing of ["BEFORE", "AFTER"]) {
      const path = `${action}-${timing}.db`;
      const result = await shell.exec(`sqlite3 ${path}`, {stdin: `CREATE TABLE t(n); INSERT INTO t VALUES(9); CREATE TABLE audit(n);
CREATE TRIGGER tr ${timing} INSERT ON t WHEN NEW.n=2 BEGIN INSERT INTO audit VALUES(NEW.n); SELECT RAISE(${action}${action === "IGNORE" ? "" : ",'stop'"}); END;
`});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
      const inserted = await shell.exec(`sqlite3 ${path} 'INSERT INTO t VALUES(1),(2),(3);'`);
      assert.equal(inserted.exitCode === 0, action === "IGNORE", `${action} ${timing}: ${inserted.stderr}`);
      const rows = action === "ABORT" ? [9] : action === "FAIL" ? (timing === "BEFORE" ? [1, 9] : [1, 2, 9]) : (timing === "BEFORE" ? [1, 3, 9] : [1, 2, 3, 9]);
      const expected = rows.map(n => `t|${n}\n`).join("") + (action === "ABORT" ? "" : "audit|2\n");
      const stored = await shell.exec(`sqlite3 ${path} "SELECT 't',n FROM t ORDER BY n; SELECT 'audit',n FROM audit;"`);
      assert.deepEqual([stored.exitCode, stored.stdout, stored.stderr], [0, expected, ""], `${action} ${timing}`);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
