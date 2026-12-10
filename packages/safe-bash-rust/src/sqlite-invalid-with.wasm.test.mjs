import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite rejects incomplete WITH clauses`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const sql of ["WITH", "WITH RECURSIVE", "WITH broken AS SELECT 1", "WITH c AS (SELECT 1)", "WITH c AS (SELECT 1),", "WITH c (SELECT 1) SELECT 2", "WITH c AS (SELECT 1 SELECT 2", "WITH c AS () SELECT 2"]) {
      const result = await shell.exec("sqlite3 :memory:", {stdin: sql});
      assert.equal(result.exitCode, 1, sql);
      assert.equal(result.stdout, "", sql);
      assert.notEqual(result.stderr, "", sql);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
