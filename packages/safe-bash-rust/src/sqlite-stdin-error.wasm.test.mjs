import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import {readFileSync} from "node:fs";

const cases = JSON.parse(readFileSync(new URL("../../safe-bash-command-sqlite3/src/stdin-error-cases.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite stdin error continuation and persistence`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const [index, item] of cases.entries()) {
      const path = `/db${index}`;
      const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
      const result = await shell.exec(`sqlite3 ${path}${item.argument ? ` ${quote(item.sql)}` : ""}`, {stdin: item.argument ? "" : item.sql});
      assert.deepEqual([result.exitCode !== 0, result.stdout], [true, item.stdout], item.name);
      assert.notEqual(result.stderr, "", item.name);
      const saved = await shell.exec(`sqlite3 ${path} 'SELECT n FROM t ORDER BY n;'`);
      assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, item.rows, ""], item.name);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});

test("Rust sqlite skips the failed input batch and stops on resource exhaustion", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    const result = await shell.exec("sqlite3 :memory:", {stdin: "CREATE TABLE t(n);\nINSERT INTO missing VALUES(1); INSERT INTO t VALUES(99);\nINSERT INTO t VALUES(2);\nSELECT n FROM t;\n"});
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "2\n");
    await assert.rejects(shell.exec("sqlite3 /limited", {
      stdin: "CREATE TABLE t(n);\nWITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM c WHERE n<100) SELECT n FROM c;\nINSERT INTO t VALUES(99);\n",
      limits: {maxLoopIterations: 10},
    }), {name: "ShellLimitError", limit: "maxLoopIterations"});
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
