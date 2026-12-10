import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 retains generated-column metadata after reopen`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    let file = 0;
    for (const [type, expression, first, next] of [
      ["TEXT COLLATE NOCASE", "n IS NOT DISTINCT FROM 'ADA'", "'Ada'", "'other'"],
      ["TEXT COLLATE RTRIM", "n IS NOT DISTINCT FROM 'a'", "'a '", "'b'"],
      ["TEXT", "n IS NOT DISTINCT FROM 1", "'1'", "'01'"],
      ["INTEGER", "n IS NOT DISTINCT FROM '01'", "1", "2"],
      ["", "n IS NOT DISTINCT FROM 1", "'1'", "1"],
    ]) for (const storage of ["VIRTUAL", "STORED"]) {
      const path = `generated-${file++}.db`;
      const setup = await shell.exec(`sqlite3 ${path}`, {stdin: `CREATE TABLE t(n ${type},flag INTEGER GENERATED ALWAYS AS (${expression}) ${storage}); INSERT INTO t(n) VALUES(${first}); SELECT flag,typeof(flag) FROM t;`});
      const flag = type === "" ? 0 : 1;
      assert.deepEqual([setup.exitCode, setup.stdout, setup.stderr], [0, `${flag}|integer\n`, ""], `${type} ${storage}`);
      for (const [value, expected] of [[next, 1 - flag], [first, flag]]) {
        const updated = await shell.exec(`sqlite3 ${path}`, {stdin: `UPDATE t SET n=${value}; SELECT flag,typeof(flag) FROM t;`});
        assert.deepEqual([updated.exitCode, updated.stdout, updated.stderr], [0, `${expected}|integer\n`, ""], `${type} ${storage}: ${value}`);
      }
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
