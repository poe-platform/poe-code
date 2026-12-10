import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import cases from "../../safe-bash-command-sqlite3/src/cte-view-cases.json" with {type: "json"};
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 evaluates CTE-backed views`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    const failures = [];
    for (const [index, item] of cases.entries()) {
      const result = await shell.exec(`sqlite3 cte-${index}.db`, {stdin: item.input});
      if (result.exitCode !== 0 || result.stdout !== item.stdout || result.stderr !== "") failures.push({name:item.name,result,expected:item.stdout});
      const reopened = await shell.exec(`sqlite3 cte-${index}.db`, {stdin: ".schema v\nSELECT * FROM v ORDER BY 1;\n"});
      if (reopened.exitCode !== 0 || reopened.stdout !== item.stdout || reopened.stderr !== "") failures.push({name:`reopen ${item.name}`,result:reopened,expected:item.stdout});
    }
    assert.deepEqual(failures, []);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});


for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 clears view guards between reads`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const [sql, stdout, error] of [
      ["CREATE VIEW v AS SELECT 7 AS n; SELECT n FROM v; SELECT n FROM v; SELECT a.n,b.n FROM v a JOIN v b;", "7\n7\n7|7\n", ""],
      ["CREATE VIEW v AS SELECT n FROM t; SELECT * FROM v;\nCREATE TABLE t(n); INSERT INTO t VALUES(7); SELECT * FROM v;", "7\n", "no such table: t"],
      ["CREATE VIEW v AS SELECT * FROM v; SELECT * FROM v;", "", "circularly defined"],
      ["CREATE VIEW v AS SELECT * FROM w; CREATE VIEW w AS SELECT * FROM v; SELECT * FROM v;", "", "circularly defined"],
    ]) {
      const result = await shell.exec("sqlite3 :memory:", {stdin: sql});
      assert.equal(result.stdout, stdout, sql);
      assert.equal(result.exitCode, error ? 1 : 0, JSON.stringify(result));
      if (!error) assert.equal(result.stderr, "");
      else assert.ok(result.stderr.includes(error), JSON.stringify(result));
      if (error === "no such table: t") assert.ok(!result.stderr.includes("circularly"));
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
