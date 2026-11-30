import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import init from "@sqlite.org/sqlite-wasm";
import { evalSyncSqlite3 } from "./index.js";
import { SqliteDatabase } from "./engine.js";
import cases from "./int64-rowid-cases.json" with { type: "json" };

const wasmBinary = await readFile(createRequire(import.meta.url).resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"));
const sqlite = await init({ wasmBinary } as Parameters<typeof init>[0]);

// Captured with native SQLite; shared with public TypeScript and forced-native Rust.
for (const item of cases) test(`int64 rowid: ${item.name}`, () => {
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), item.args), item.stdout);
});

for (const auto of [false, true]) test(`int64 rowid persistence, autoincrement=${auto}`, () => {
  const db = new SqliteDatabase();
  db.exec(`CREATE TABLE t(id INTEGER PRIMARY KEY ${auto ? "AUTOINCREMENT" : ""}); INSERT INTO t VALUES(9007199254740993),(9223372036854775806),(-9223372036854775808);`);
  const reopened = new SqliteDatabase();
  reopened.loadFromBytes(db.serializeToBytes());
  assert.deepEqual(reopened.exec("SELECT id FROM t ORDER BY id"), db.exec("SELECT id FROM t ORDER BY id"));
  assert.deepEqual(reopened.exec("INSERT INTO t DEFAULT VALUES RETURNING id")[0]!.rows, [[9223372036854775807n]]);
});

for (const alias of ["id", "rowid"]) for (const value of ["9223372036854775808", "-9223372036854775809", "1.5", "'x'", "x'01'"]) test(`reject invalid ${alias} ${value}`, () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE t(id INTEGER PRIMARY KEY)");
  assert.throws(() => db.exec(`INSERT INTO t(${alias}) VALUES(${value})`), /datatype mismatch/);
});

for (const auto of [false, true]) test(`allocate after int64 maximum, autoincrement=${auto}`, () => {
  const db = new SqliteDatabase();
  db.exec(`CREATE TABLE t(id INTEGER PRIMARY KEY ${auto ? "AUTOINCREMENT" : ""}); INSERT INTO t VALUES(9223372036854775807);`);
  if (auto) assert.throws(() => db.exec("INSERT INTO t DEFAULT VALUES"), /database or disk is full/);
  else {
    const rowid = db.exec("INSERT INTO t DEFAULT VALUES RETURNING rowid")[0]!.rows[0]![0];
    assert.ok(typeof rowid === "number" || typeof rowid === "bigint");
    assert.ok(rowid > 0 && rowid < 9223372036854775807n);
  }
});

test("dump restores exact rowids and autoincrement sequence", () => {
  const sql = "CREATE TABLE t(id INTEGER PRIMARY KEY AUTOINCREMENT); INSERT INTO t VALUES(9007199254740993);";
  const dump = evalSyncSqlite3(new TextEncoder().encode(sql + "\n.dump\n"), [":memory:"]);
  assert.equal(typeof dump, "string");
  const native = new sqlite.oo1.DB();
  try {
    native.exec(dump!);
    native.exec("INSERT INTO t DEFAULT VALUES");
    assert.deepEqual(native.selectArrays("SELECT CAST(id AS TEXT) FROM t ORDER BY id"), [["9007199254740993"], ["9007199254740994"]]);
  } finally { native.close(); }
});

for (const fromNative of [false, true]) test(`int64 database interoperability, from native=${fromNative}`, () => {
  const native = new sqlite.oo1.DB();
  const safe = new SqliteDatabase();
  const sql = "CREATE TABLE t(id INTEGER PRIMARY KEY, x TEXT UNIQUE); INSERT INTO t VALUES(-9223372036854775808,'min'),(9007199254740993,'large'),(9223372036854775807,'max');";
  const query = "SELECT CAST(rowid AS TEXT), x FROM t ORDER BY rowid";
  try {
    if (fromNative) {
      native.exec(sql);
      safe.loadFromBytes(sqlite.capi.sqlite3_js_db_export(native));
    } else {
      safe.exec(sql);
      const bytes = safe.serializeToBytes();
      const pointer = sqlite.wasm.allocFromTypedArray(bytes);
      assert.equal(sqlite.capi.sqlite3_deserialize(native, "main", pointer, bytes.length, bytes.length,
        sqlite.capi.SQLITE_DESERIALIZE_FREEONCLOSE), 0);
    }
    assert.deepEqual(native.selectArrays("PRAGMA integrity_check"), [["ok"]]);
    assert.deepEqual(safe.exec(query)[0]!.rows, native.selectArrays(query));
  } finally { native.close(); }
});

test("large rowids survive interior B-tree pages and implicit rowid dump", () => {
  const safe = new SqliteDatabase();
  safe.exec("CREATE TABLE t(x); CREATE INDEX ix ON t(x)");
  for (let i = 0; i < 80; i++) safe.exec("INSERT INTO t(rowid,x) VALUES(?,?)", [9007199254740993n + BigInt(i), "x".repeat(100) + i]);
  const native = new sqlite.oo1.DB();
  try {
    const bytes = safe.serializeToBytes();
    const pointer = sqlite.wasm.allocFromTypedArray(bytes);
    assert.equal(sqlite.capi.sqlite3_deserialize(native, "main", pointer, bytes.length, bytes.length,
      sqlite.capi.SQLITE_DESERIALIZE_FREEONCLOSE), 0);
    assert.deepEqual(native.selectArrays("PRAGMA integrity_check"), [["ok"]]);
    const reopened = new SqliteDatabase();
    reopened.loadFromBytes(bytes);
    assert.deepEqual(reopened.exec("SELECT rowid,x FROM t ORDER BY rowid"), safe.exec("SELECT rowid,x FROM t ORDER BY rowid"));
  } finally { native.close(); }
  const dump = evalSyncSqlite3(new TextEncoder().encode("CREATE TABLE t(x); INSERT INTO t(rowid,x) VALUES(9007199254740993,1);\n.dump --preserve-rowids\n"), [":memory:"]);
  assert.equal(typeof dump, "string");
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(dump + "\nSELECT rowid FROM t;"), [":memory:"]), "9007199254740993\n");
});

for (const alias of ["id", "rowid", "_rowid_", "oid"]) test(`exact RETURNING ${alias} and generated primary key`, () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE t(id INTEGER PRIMARY KEY, x AS (id))");
  assert.deepEqual(db.exec(`INSERT INTO t(${alias}) VALUES(9007199254740993) RETURNING rowid,id,x`)[0]!.rows,
    [[9007199254740993n, 9007199254740993n, 9007199254740993n]]);
  assert.deepEqual(db.exec("INSERT INTO t DEFAULT VALUES RETURNING rowid,id,x")[0]!.rows,
    [[9007199254740994n, 9007199254740994n, 9007199254740994n]]);
  assert.throws(() => db.exec(`INSERT INTO t(${alias}) VALUES(9007199254740993)`), /UNIQUE constraint failed/);
});
