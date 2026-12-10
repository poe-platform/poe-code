import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/temporary-view-cases.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} temporary views stay connection-local`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const item of cases) {
      const result = await shell.exec("sqlite3 :memory:", {stdin: item.sql});
      assert.deepEqual([result.exitCode, result.stdout], [item.exitCode, item.stdout], item.name);
      if (item.error) assert.ok(result.stderr.includes(item.error), `${item.name}: ${result.stderr}`);
      else assert.equal(result.stderr, "", item.name);
    }
    const schema = await shell.exec("sqlite3 :memory:", {stdin: "CREATE TEMP VIEW hidden AS SELECT 42 AS x;\n.schema temp.hidden\n.tables\n"});
    assert.deepEqual([schema.exitCode, schema.stdout.trimEnd(), schema.stderr], [0, "CREATE VIEW temp.hidden AS SELECT 42 AS x\n/* temp.hidden(x) */;\ntemp.hidden", ""]);
    const setup = "CREATE VIEW kept AS SELECT 7 AS x; CREATE TEMP VIEW hidden AS SELECT 42 AS x;\n";
    const dump = await shell.exec("sqlite3 /db", {stdin: setup + ".save /saved\n.backup /backup\n.dump\n"});
    assert.deepEqual([dump.exitCode, dump.stderr], [0, ""]);
    assert.ok(dump.stdout.includes("CREATE VIEW kept"), dump.stdout);
    assert.ok(!dump.stdout.includes("hidden"), dump.stdout);
    for (const database of ["/db", "/saved", "/backup"]) {
      const reopened = await shell.exec(`sqlite3 ${database}`, {stdin: "SELECT name FROM main.sqlite_schema; SELECT count(*) FROM temp.sqlite_schema; SELECT * FROM kept;"});
      assert.deepEqual([reopened.exitCode, reopened.stdout, reopened.stderr], [0, "kept\n0\n7\n", ""], database);
    }
    const opened = await shell.exec("sqlite3 :memory:", {stdin: "CREATE TEMP VIEW hidden AS SELECT 42;\n.open /saved\nSELECT count(*) FROM temp.sqlite_schema;\n"});
    assert.deepEqual([opened.exitCode, opened.stdout, opened.stderr], [0, "0\n", ""]);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} qualified drops with foreign keys preserve temporary namesakes`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const target of ["main.t", 'main."t"']) {
      const result = await shell.exec("sqlite3 :memory:", {stdin: `
PRAGMA foreign_keys=ON;
CREATE TABLE t(n INTEGER PRIMARY KEY);
INSERT INTO t VALUES(19);
CREATE TEMP TABLE t(n);
INSERT INTO temp.t VALUES(42);
DROP TABLE ${target};
SELECT n FROM temp.t;
SELECT count(*) FROM main.sqlite_schema WHERE name='t';
`});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "42\n0\n", ""], target);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
