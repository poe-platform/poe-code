import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 switches connections without losing committed data`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const begin of ["BEGIN", "SAVEPOINT outer"]) {
      const result = await shell.exec("sqlite3 :memory:", {stdin: `.open --new first.db\nCREATE TABLE t(v); INSERT INTO t VALUES(1); ${begin}; INSERT INTO t VALUES(2);\n.open --new second.db\nCREATE TABLE u(v); INSERT INTO u VALUES(3);\n.open --readonly first.db\nSELECT v FROM t;\n.open second.db\nINSERT INTO u VALUES(4); SELECT v FROM u;\n`});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "1\n3\n4\n", ""]);
      const saved = await shell.exec("sqlite3 first.db 'SELECT v FROM t;'; sqlite3 second.db 'SELECT v FROM u;'");
      assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, "1\n3\n4\n", ""]);
    }
    for (const command of [".open", '.open ""', ".open :memory:", ".open --new first.db"]) {
      const result = await shell.exec("sqlite3 :memory:", {stdin: `CREATE TABLE old(n);\n${command}\n.tables\nSELECT 7;\n`});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "7\n", ""]);
    }
    for (const target of ["--readonly missing.db", "--ifexists missing.db", "missing/child.db"]) {
      const result = await shell.exec("sqlite3 :memory:", {stdin: `CREATE TABLE old(n);\n.open ${target}\n.tables\nCREATE TABLE after(n);\n.tables\n`});
      assert.deepEqual([result.exitCode, result.stdout], [0, "after\n"]);
      assert.match(result.stderr, /using substitute in-memory database/);
    }
    for (const command of [".open --invalid second.db", ".open ---new first.db", ".open second.db extra.db"]) {
      const result = await shell.exec("sqlite3 :memory:", {stdin: `CREATE TABLE old(n);\n${command}\n.tables\n`});
      assert.deepEqual([result.exitCode, result.stdout], [1, "old\n"]);
      const bail = await shell.exec("sqlite3 :memory:", {stdin: `.bail on\n${command}\n.print unexpected\n`});
      assert.deepEqual([bail.exitCode, bail.stdout], [1, ""]);
    }
    await shell.exec("printf 'not a database' > bad.db");
    const corrupt = await shell.exec("sqlite3 :memory:", {stdin: ".open bad.db\nCREATE TABLE overwritten(n);\n.tables\n.open :memory:\nSELECT 2;\n"});
    assert.deepEqual([corrupt.exitCode, corrupt.stdout], [1, "2\n"]);
    assert.match(corrupt.stderr, /file is not a database/);
    assert.equal((await shell.exec("cat bad.db")).stdout, "not a database");
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
