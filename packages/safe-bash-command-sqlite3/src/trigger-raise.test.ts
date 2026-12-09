import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";
import test from "node:test";
import init from "@sqlite.org/sqlite-wasm";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {createCommandArguments} from "safe-bash-contracts";
import {SqliteDatabase} from "./engine.js";
import {createSqlite3Command} from "./index.js";

const wasmBinary = await readFile(createRequire(import.meta.url).resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"));
const sqlite = await init({wasmBinary, printErr() {}} as Parameters<typeof init>[0]);

for (const action of ["ABORT", "FAIL", "IGNORE", "ROLLBACK"]) for (const timing of ["BEFORE", "AFTER"]) {
  const setup = `CREATE TABLE t(n); INSERT INTO t VALUES(9); CREATE TABLE audit(n);
    CREATE TRIGGER tr ${timing} INSERT ON t WHEN NEW.n=2 BEGIN
    INSERT INTO audit VALUES(NEW.n); SELECT RAISE(${action}${action === "IGNORE" ? "" : ",'stop'"}); END;`;
  const insert = "INSERT INTO t VALUES(1),(2),(3);";
  const rows = action === "ABORT" || action === "ROLLBACK" ? [9]
    : action === "FAIL" ? (timing === "BEFORE" ? [1,9] : [1,2,9])
    : (timing === "BEFORE" ? [1,3,9] : [1,2,3,9]);
  const audit = action === "ABORT" || action === "ROLLBACK" ? [] : [[2]];

  test(`trigger ${action} ${timing} preserves native statement effects`, () => {
    const db = new SqliteDatabase();
    db.exec(setup);
    if (action === "IGNORE") db.exec(insert);
    else assert.throws(() => db.exec(insert), /stop/);
    assert.deepEqual(db.exec("SELECT n FROM t ORDER BY n")[0]!.rows, rows.map(n => [n]));
    assert.deepEqual(db.exec("SELECT n FROM audit")[0]!.rows, audit);
  });

  test(`command persists trigger ${action} ${timing} effects after reopen`, async () => {
    const fs = createMemoryFuseFileSystem();
    async function run(sql: string) {
      let stdout = "", stderr = "";
      const result = await createSqlite3Command().execute({
        command: "sqlite3", ...createCommandArguments(["/db", sql]),
        cwd: "/", env: {}, fs: fs, signal: new AbortController().signal,
        stdin: {async *[Symbol.asyncIterator]() {}},
        stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
      });
      return {...result, stdout, stderr};
    }
    assert.deepEqual(await run(setup), {exitCode: 0, stdout: "", stderr: ""});
    assert.equal((await run(insert)).exitCode === 0, action === "IGNORE");
    assert.deepEqual(await run("SELECT 't',n FROM t ORDER BY n; SELECT 'audit',n FROM audit;"), {
      exitCode: 0, stdout: rows.map(n => `t|${n}\n`).join("") + (audit.length ? "audit|2\n" : ""), stderr: ""
    });
  });
}

for (const begin of ["BEGIN", "SAVEPOINT outer_tx"]) test(`trigger ROLLBACK unwinds ${begin}`, () => {
  const db = new SqliteDatabase();
  db.exec(`CREATE TABLE t(n); INSERT INTO t VALUES(9);
    CREATE TRIGGER tr BEFORE INSERT ON t WHEN NEW.n=2 BEGIN SELECT RAISE(ROLLBACK,'stop'); END;
    ${begin}; INSERT INTO t VALUES(8);`);
  assert.throws(() => db.exec("INSERT INTO t VALUES(1),(2),(3)"), /stop/);
  assert.deepEqual(db.exec("SELECT n FROM t")[0]!.rows, [[9]]);
  assert.equal(db.inTransaction, false);
});

for (const action of ["ABORT", "FAIL", "IGNORE", "ROLLBACK"]) test(`nested trigger ${action} matches native effects`, () => {
  const db = new SqliteDatabase();
  const native = new sqlite.oo1.DB();
  const setup = `CREATE TABLE parent(n); CREATE TABLE child(n); CREATE TABLE audit(n);
    CREATE TRIGGER child_trigger AFTER INSERT ON child WHEN NEW.n=2 BEGIN
    INSERT INTO audit VALUES(NEW.n); SELECT RAISE(${action}${action === "IGNORE" ? "" : ",'stop'"}); END;
    CREATE TRIGGER parent_trigger AFTER INSERT ON parent BEGIN INSERT INTO child VALUES(NEW.n),(2),(3); END;
    BEGIN; INSERT INTO audit VALUES(9);`;
  const mutation = "INSERT INTO parent VALUES(1),(4)";
  try {
    db.exec(setup); native.exec(setup);
    if (action === "IGNORE") {db.exec(mutation); native.exec(mutation);}
    else {
      assert.throws(() => native.exec(mutation), /stop/);
      assert.throws(() => db.exec(mutation), /stop/);
    }
    for (const table of ["parent", "child", "audit"]) {
      const query = `SELECT n FROM ${table} ORDER BY n`;
      assert.deepEqual(db.exec(query)[0]!.rows, native.selectArrays(query), table);
    }
    assert.equal(db.inTransaction, action !== "ROLLBACK");
    if (action === "ROLLBACK") assert.throws(() => native.exec("COMMIT"), /no transaction is active/);
    else native.exec("COMMIT");
  } finally {native.close();}
});

for (const action of ["ABORT", "FAIL", "IGNORE", "ROLLBACK"]) for (const timing of ["BEFORE", "AFTER"]) {
  for (const event of ["INSERT", "UPDATE", "DELETE"]) for (const conflict of ["", "OR FAIL", "OR ROLLBACK"]) {
    if (event === "DELETE" && conflict) continue;
    test(`native trigger parity: ${action} ${timing} ${event} ${conflict}`, () => {
      const db = new SqliteDatabase();
      const native = new sqlite.oo1.DB();
      const field = event === "DELETE" ? "OLD.n" : "NEW.n";
      const setup = `CREATE TABLE t(n); CREATE TABLE audit(n); CREATE TABLE pending(n);
        INSERT INTO t VALUES(1),(2),(3),(9);
        CREATE TRIGGER tr ${timing} ${event} ON t WHEN ${field}=${event === "DELETE" ? 2 : 12}
        BEGIN INSERT INTO audit VALUES(${field}); SELECT RAISE(${action}${action === "IGNORE" ? "" : ",'stop'"}); END;
        BEGIN; INSERT INTO pending VALUES(8);`;
      const mutation = event === "INSERT" ? `INSERT ${conflict} INTO t VALUES(11),(12),(13)`
        : event === "UPDATE" ? `UPDATE ${conflict} t SET n=n+10` : "DELETE FROM t";
      try {
        db.exec(setup); native.exec(setup);
        if (action === "IGNORE") {db.exec(mutation); native.exec(mutation);}
        else {
          assert.throws(() => native.exec(mutation), /stop/);
          assert.throws(() => db.exec(mutation), /stop/);
        }
        for (const table of ["t", "audit", "pending"]) {
          const query = `SELECT n FROM ${table} ORDER BY n`;
          assert.deepEqual(db.exec(query)[0]!.rows, native.selectArrays(query), table);
        }
        assert.equal(db.inTransaction, action !== "ROLLBACK");
    if (action === "ROLLBACK") assert.throws(() => native.exec("COMMIT"), /no transaction is active/);
    else native.exec("COMMIT");
      } finally {native.close();}
    });
  }
}
