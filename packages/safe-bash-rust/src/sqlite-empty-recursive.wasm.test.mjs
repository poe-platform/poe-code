import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite empty recursive CTEs have no rows`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const flags of ["", "-json", "-csv", "-header"]) for (const projection of ["n", "sum(n) over ()"]) {
      const sql = `CREATE TABLE t(n); WITH RECURSIVE c(n) AS (SELECT n FROM t UNION ALL SELECT n+1 FROM c WHERE n<3) SELECT ${projection} FROM c;`;
      const result = await shell.exec(`sqlite3 ${flags} :memory:`, {stdin: sql});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""], `${flags} ${projection}`);
    }
    for (const sql of ["WITH c(n) AS (SELECT 1) rubbish"]) {
      const result = await shell.exec("sqlite3 :memory:", {stdin: sql});
      assert.equal(result.exitCode, 1, sql);
      assert.equal(result.stdout, "", sql);
      assert.notEqual(result.stderr, "", sql);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
