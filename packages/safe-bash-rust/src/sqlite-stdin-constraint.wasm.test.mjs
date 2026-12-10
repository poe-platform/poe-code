import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/stdin-constraint-cases.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite stdin constraint diagnostics and persistence`, async () => {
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
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.code, item.stdout, item.stderr], item.name);
      const saved = await shell.exec(`sqlite3 ${path} 'SELECT n FROM t ORDER BY n;'`);
      assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, item.rows, ""], item.name);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
