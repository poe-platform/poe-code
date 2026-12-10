import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/readonly-temp-cases.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} readonly main permits temporary schema writes`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    const setup = await shell.exec("sqlite3 /db", {stdin: "CREATE TABLE t(v); INSERT INTO t VALUES(7); CREATE VIEW kept AS SELECT v FROM t; CREATE INDEX kept_ix ON t(v);"});
    assert.deepEqual([setup.exitCode, setup.stderr], [0, ""]);
    const before = await shell.exec("base64 /db");
    assert.equal(before.exitCode, 0);
    for (const item of cases) {
      const result = await shell.exec("sqlite3 -readonly /db", {stdin: item.sql});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.errors ? 1 : 0, item.stdout, "Error: attempt to write a readonly database\n".repeat(item.errors)], item.name);
      assert.deepEqual(await shell.exec("base64 /db"), before, item.name);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
