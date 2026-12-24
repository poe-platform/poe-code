import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { SqliteDatabase } from "./engine.js";

// Recorded SQLite 3.45.0 expectations, built with SQLITE_ENABLE_RTREE.
// RTree is an optional upstream build capability.
// sqlite-amalgamation-3450000.zip SHA-256:
// bde30d13ebdf84926ddd5e8b6df145be03a577a48fd075a087a5dd815bcdf740
const cases: { name: string; sql: string; exitCode: number; rows?: unknown[][] }[] = JSON.parse(readFileSync(new URL("../tests/fixtures/sqlite-rtree.json", import.meta.url), "utf8"));
for (const item of cases) test(`RTree recorded SQLite result: ${item.name}`, () => {
  const db = new SqliteDatabase(200);
  if (item.exitCode) {
    assert.throws(() => db.exec(item.sql), /constraint failed/);
  } else {
    const result = db.exec(item.sql).at(-1)!;
    assert.deepEqual(result.rows.map(row => row.map(value => value instanceof Number ? value.valueOf() : value)), item.rows);
  }
});

test("RTree overlap queries and persistence", () => {
  const db = new SqliteDatabase(200);
  db.exec("CREATE VIRTUAL TABLE t USING rtree(id,x1,x2,y1,y2); INSERT INTO t VALUES(1,0,2,0,2)");
  assert.deepEqual(db.exec("SELECT id FROM t WHERE x1<=1 AND x2>=1")[0]!.rows, [[1]]);
  const reopened = new SqliteDatabase(200);
  reopened.loadFromBytes(db.serializeToBytes());
  assert.deepEqual(reopened.exec("SELECT * FROM t")[0]!.rows.map(row => row.map(value => value instanceof Number ? value.valueOf() : value)), [[1,0,2,0,2]]);
  reopened.exec("UPDATE t SET x2=3 WHERE id=1; INSERT INTO t VALUES(2,5,6,5,6); DELETE FROM t WHERE id=2");
  assert.deepEqual(reopened.exec("SELECT id FROM t WHERE x2>=3")[0]!.rows, [[1]]);
});

test("RTree reads a recorded upstream multi-node database and writes all rows back", () => {
  const db = new SqliteDatabase(200);
  db.loadFromBytes(readFileSync(new URL("../tests/fixtures/sqlite-rtree.db", import.meta.url)));
  assert.deepEqual(db.exec("SELECT count(*),sum(id) FROM t")[0]!.rows, [[120,7260]]);
  assert.deepEqual(db.exec("SELECT id FROM t WHERE x1<=75 AND x2>=75 ORDER BY id")[0]!.rows, [[74],[75]]);
  const reopened = new SqliteDatabase(200);
  reopened.loadFromBytes(db.serializeToBytes());
  assert.deepEqual(reopened.exec("SELECT count(*),sum(id) FROM t")[0]!.rows, [[120,7260]]);
});

test("RTree bounds and duplicate failures leave the statement unchanged", () => {
  const db = new SqliteDatabase(10);
  db.exec("CREATE VIRTUAL TABLE t USING rtree(id,a,b); INSERT INTO t VALUES(1,0,1),(2,2,3)");
  assert.throws(() => db.exec("UPDATE t SET a=2"), /rtree constraint failed/);
  assert.throws(() => db.exec("UPDATE t SET id=1"), /constraint failed/);
  assert.deepEqual(db.exec("SELECT id FROM t ORDER BY id")[0]!.rows, [[1],[2]]);
});

test("RTree storage names cannot collide with application tables", () => {
  for (const suffix of ["node", "rowid", "parent"]) {
    const db = new SqliteDatabase();
    db.exec(`CREATE TABLE t_${suffix}(value)`);
    assert.throws(() => db.exec("CREATE VIRTUAL TABLE t USING rtree(id,a,b)"), /already exists/);
    const other = new SqliteDatabase();
    other.exec("CREATE VIRTUAL TABLE t USING rtree(id,a,b)");
    assert.throws(() => other.exec(`CREATE TABLE t_${suffix}(value)`), /already exists/);
  }
});

test("RTree enforces row limits on writes and imported trees", () => {
  const db = new SqliteDatabase(1);
  db.exec("CREATE VIRTUAL TABLE t USING rtree(id,a,b); INSERT INTO t VALUES(1,0,1)");
  assert.throws(() => db.exec("INSERT INTO t VALUES(2,2,3)"), /maxRows/);
  assert.throws(() => new SqliteDatabase(1).loadFromBytes(readFileSync(new URL("../tests/fixtures/sqlite-rtree.db", import.meta.url))), /maxRows/);
});

for (const columns of ["id", "id,a", "id,a,b,c", "id,a,b,c,d,e,f,g,h,i,j,k,l", "id,a,a", "id,a,b,+label"]) {
  test(`RTree rejects unsupported definition ${columns}`, () => {
    assert.throws(() => new SqliteDatabase().exec(`CREATE VIRTUAL TABLE t USING rtree(${columns})`));
  });
}

test("RTree persistence handles empty roots and multiple internal levels", () => {
  for (const count of [0, 2602]) {
    const db = new SqliteDatabase(3000);
    db.exec("CREATE VIRTUAL TABLE t USING rtree(id,a,b)");
    // Bind a single INSERT so this exercises RTree storage without recursive SQL overhead.
    for (let id = 1; id <= count; id++) db.exec("INSERT INTO t VALUES(?,?,?)", [id,id,id+1]);
    const reopened = new SqliteDatabase(3000);
    reopened.loadFromBytes(db.serializeToBytes());
    assert.deepEqual(reopened.exec("SELECT count(*) FROM t")[0]!.rows, [[count]]);
  }
});
