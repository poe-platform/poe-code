import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {SqliteDatabase} from "./engine.js";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import cases from "./foreign-key-check-cases.json" with {type: "json"};

// Recorded from native SQLite 3.45.1 with foreign-key enforcement off during setup.
for (const item of cases) {
  const sql = `${item.setup}\n${item.query}`;
  const stdout = item.rows.length ? "[" + item.rows.map(row => JSON.stringify(
    Object.fromEntries(item.columns.map((column, i) => [column, row[i]])))).join(",\n") + "]\n" : "";

  test(`foreign_key_check engine and sync: ${item.name}`, () => {
    const db = new SqliteDatabase();
    db.exec(item.setup);
    assert.deepEqual(db.exec(item.query), [{columns: item.columns, rows: item.rows}]);
    assert.equal(evalSyncSqlite3(undefined, ["-json", ":memory:", sql]), stdout);
    assert.equal(evalSyncSqlite3(new TextEncoder().encode(sql), ["-json", ":memory:"]), stdout);
  });

  for (const input of ["argument", "fragmented stdin", "reopened file"]) {
    // Temporary tables intentionally do not survive reopening a database file.
    if (input === "reopened file" && item.setup.includes("TEMP TABLE")) continue;
    test(`foreign_key_check ${input}: ${item.name}`, async () => {
      const fs = createMemoryFuseFileSystem();
      let actual = "", stderr = "";
      const context = {
        command: "sqlite3", cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdout: {async write(bytes: Uint8Array) {actual += new TextDecoder().decode(bytes);}},
        stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}},
      };
      try {
        if (input === "reopened file") {
          const setup = await createSqlite3Command().execute({...context,
            ...createCommandArguments(["/data.db", item.setup]), stdin: toByteSource("")});
          assert.deepEqual([setup.exitCode, actual, stderr], [0, "", ""]);
        }
        const result = await createSqlite3Command().execute({...context,
          ...createCommandArguments(input === "fragmented stdin" ? ["-json", ":memory:"] :
            ["-json", input === "reopened file" ? "/data.db" : ":memory:", input === "reopened file" ? item.query : sql]),
          stdin: input === "fragmented stdin" ? {async *[Symbol.asyncIterator]() {
            const bytes = new TextEncoder().encode(sql);
            for (let i = 0; i < bytes.length; i += 3) yield bytes.subarray(i, i + 3);
          }} : toByteSource("")});
        assert.deepEqual([result.exitCode, actual, stderr], [0, stdout, ""]);
      } finally {await fs.destroy();}
    });
  }
}

test("foreign_key_check rejects a missing child table", () => {
  assert.throws(() => new SqliteDatabase().exec("PRAGMA foreign_key_check(absent)"), /no such table: absent/);
});

test("foreign_key_check visits every main child table and scopes temporary tables", () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE p(id PRIMARY KEY); CREATE TABLE c(x REFERENCES p); CREATE TABLE d(x REFERENCES p); INSERT INTO c VALUES(2); INSERT INTO d VALUES(3); CREATE TEMP TABLE c(x REFERENCES absent); INSERT INTO temp.c VALUES(4);");
  // Native SQLite 3.45.1 rows, normalized because table enumeration has no ORDER BY.
  assert.deepEqual(db.exec("PRAGMA foreign_key_check")[0]!.rows.sort(), [["c", 1, "p", 0], ["d", 1, "p", 0]]);
  assert.deepEqual(db.exec("PRAGMA foreign_key_check(c)")[0]!.rows, [["c", 1, "absent", 0]]);
  assert.deepEqual(db.exec("PRAGMA main.foreign_key_check(c)")[0]!.rows, [["c", 1, "p", 0]]);
  assert.deepEqual(db.exec("PRAGMA temp.foreign_key_check")[0]!.rows, [["c", 1, "absent", 0]]);
});

test("foreign_key_check caps violations even when each table fits maxRows", () => {
  const db = new SqliteDatabase(2);
  db.exec("CREATE TABLE p(id PRIMARY KEY); CREATE TABLE c(a REFERENCES p,b REFERENCES p); INSERT INTO c VALUES(1,2),(3,4);");
  assert.throws(() => db.exec("PRAGMA foreign_key_check"), /maxRows limit exceeded/);
});

test("foreign_key_check reports the command maxRows limit without publishing partial results", async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    const result = await createSqlite3Command({limits: {maxRows: 2}}).execute({
      command: "sqlite3", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments([":memory:", "CREATE TABLE p(id PRIMARY KEY); CREATE TABLE c(a REFERENCES p,b REFERENCES p); INSERT INTO c VALUES(1,2),(3,4); PRAGMA foreign_key_check;"]),
      stdin: toByteSource(""),
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.notEqual(result.exitCode, 0);
    assert.equal(stdout, "");
    assert.match(stderr, /maxRows/);
  } finally {await fs.destroy();}
});

test("foreign_key_check yields during parent scans and can be cancelled", async () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE p(id PRIMARY KEY); CREATE TABLE c(id REFERENCES p); INSERT INTO p SELECT value FROM generate_series(1,10000); INSERT INTO c VALUES(10001);");
  const controller = new AbortController();
  const reason = new Error("cancel foreign key scan");
  const pending = db.executeStatementAsync("PRAGMA foreign_key_check", controller.signal);
  // Cancellation after starting the query requires a cooperative yield inside the scan.
  controller.abort(reason);
  await assert.rejects(pending, error => error === reason);
  assert.deepEqual(db.exec("PRAGMA foreign_key_check")[0]!.rows, [["c", 1, "p", 0]]);
});
