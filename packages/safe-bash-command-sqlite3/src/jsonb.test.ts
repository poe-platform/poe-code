import assert from "node:assert/strict";
import test from "node:test";
import {SqliteDatabase} from "./engine.js";
import {evalSyncSqlite3} from "./index.js";
import cases from "./jsonb-cases.json" with {type: "json"};

// Recorded from the upstream SQLite 3.45.0 amalgamation; no reference tool in tests.
for (const c of cases) test(`SQL JSONB: ${c.name}`, () => {
  const db = new SqliteDatabase();
  if (c.error) {
    assert.throws(() => db.exec(c.sql), (error: Error) => error.message.includes(c.error));
  } else {
    assert.equal(db.exec(c.sql).flatMap(set => set.rows.map(row => row.join("|") + "\n")).join(""), c.stdout);
  }
});

test("SQL JSONB survives database serialization", () => {
  const db = new SqliteDatabase();
  db.exec(`CREATE TABLE t(v BLOB); INSERT INTO t VALUES(jsonb('{"a":1}'));`);
  const reopened = new SqliteDatabase();
  reopened.loadFromBytes(db.serializeToBytes());
  assert.deepEqual(reopened.exec("SELECT typeof(v),hex(v),json(v) FROM t")[0]!.rows,
    [["blob", "4C17611331", '{"a":1}']]);
});

test("JSONB remains a BLOB in distinct, grouped, and window keys", () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE t(v); INSERT INTO t VALUES(jsonb('1')),(1),(x'61'),(jsonb('1'))");
  assert.deepEqual(db.exec("SELECT count(DISTINCT v) FROM t")[0]!.rows, [[3]]);
  assert.deepEqual(db.exec("SELECT count(*) FROM t GROUP BY v ORDER BY count(*)")[0]!.rows, [[1],[1],[2]]);
  assert.deepEqual(db.exec("SELECT count(*) OVER(PARTITION BY v) FROM t ORDER BY rowid")[0]!.rows, [[2],[1],[1],[2]]);
});

test("sqlite3 CLI renders JSONB conversion", () => {
  assert.equal(evalSyncSqlite3(undefined, [":memory:", `SELECT json(jsonb('{"a":1}'));`]), '{"a":1}\n');
});

test("SQL JSONB owns exact buffers across header-size boundaries", () => {
  const db = new SqliteDatabase();
  for (const size of [0, 11, 12, 255, 256, 65535, 65536]) {
    const json = JSON.stringify("x".repeat(size));
    const blob = db.exec("SELECT jsonb(?)", [json])[0]!.rows[0]![0] as Uint8Array;
    const width = size < 12 ? 1 : size < 256 ? 2 : size < 65536 ? 3 : 5;
    assert.equal(blob.length, size + width);
    assert.equal(blob.buffer.byteLength, blob.length);
    assert.equal(db.exec("SELECT json(?)", [blob])[0]!.rows[0]![0], json);
  }
});

test("SQL JSONB conversion respects the output limit before allocation", () => {
  const db = new SqliteDatabase(Infinity, undefined, 4);
  for (const value of ['{"a":1}', Uint8Array.of(0x4c, 0x17, 0x61, 0x13, 0x31)]) {
    assert.throws(() => db.exec("SELECT length(jsonb(?))", [value]), /maxOutputBytes/);
  }
});

test("SQL JSONB rejects excessive binary nesting and huge declared lengths", () => {
  const db = new SqliteDatabase();
  let blob = Uint8Array.of(0);
  for (let depth = 0; depth < 1002; depth++) {
    const wrapped = new Uint8Array(blob.length + 3);
    wrapped.set([0xdb, blob.length >> 8, blob.length & 255]);
    wrapped.set(blob, 3);
    blob = wrapped;
  }
  assert.throws(() => db.exec("SELECT json(?)", [blob]), /malformed JSON/);
  assert.deepEqual(db.exec("SELECT json_valid(?,8)", [blob])[0]!.rows, [[0]]);
});
