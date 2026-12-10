import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 parenthesized table groups preserve rows`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const source of ["(a JOIN b ON a.n=b.n)", "(a JOIN b ON a.n=b.n) AS a"]) {
      const result = await shell.exec("sqlite3 :memory:", {stdin: `CREATE TABLE a(n); INSERT INTO a VALUES(7); CREATE TABLE b(n); INSERT INTO b VALUES(7); SELECT a.n FROM ${source};`});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "7\n", ""]);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
