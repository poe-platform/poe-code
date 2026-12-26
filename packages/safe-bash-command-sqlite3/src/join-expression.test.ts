import assert from "node:assert/strict";
import test from "node:test";
import { SqliteDatabase, type SqlValue } from "./engine.js";

for (const condition of ["b.id=a.id+1", "a.id+?=b.id", "b.id=CAST(a.id+1 AS INTEGER)"]) {
  test(`outer expression join has linear work: ${condition}`, () => {
    for (const count of [32, 256, 1024]) {
      const db = new SqliteDatabase();
      db.exec(`CREATE TABLE t(id INTEGER PRIMARY KEY, v INT);
        INSERT INTO t VALUES ${Array.from({ length: count }, (_, i) => `(${i + 1},${2 * (i + 1)})`).join(",")}`);
      const steps = db["executeStatementSteps"](
        `SELECT count(*),sum(b.v) FROM t a JOIN t b ON ${condition}`, [1]);
      let work = 0;
      let step = steps.next();
      while (!step.done) {
        assert.ok(++work < 25 * count + 300, `too much join work at ${count} rows: ${work}`);
        step = steps.next();
      }
      assert.deepEqual(step.value!.rows, [[count - 1, count * (count + 1) - 2]]);
    }
  });
}

for (const join of ["INNER", "LEFT", "RIGHT", "FULL"]) {
  test(`outer expression preserves ${join} duplicates, NULLs and residual predicates`, () => {
    const db = new SqliteDatabase();
    db.exec(`CREATE TABLE a(id INT); CREATE TABLE b(id INT, tag TEXT);
      INSERT INTO a VALUES (1),(1),(2),(NULL),(4);
      INSERT INTO b VALUES (2,'x'),(2,'y'),(3,'skip'),(NULL,'null'),(8,'z');`);
    const rows: SqlValue[][] = [[1, 2, "x"], [1, 2, "x"], [1, 2, "y"], [1, 2, "y"]];
    if (join === "LEFT" || join === "FULL") rows.push([null, null, null], [2, null, null], [4, null, null]);
    if (join === "RIGHT" || join === "FULL") rows.push([null, null, "null"], [null, 3, "skip"], [null, 8, "z"]);
    const sort = (values: unknown[][]) => values.map(row => JSON.stringify(row)).sort();
    assert.deepEqual(sort(db.exec(`SELECT a.id,b.id,b.tag FROM a ${join} JOIN b
      ON b.id=a.id+1 AND b.tag!='skip'`)[0]!.rows), sort(rows));
  });
}

for (const { type, left, right, key, expected } of [
  { type: "TEXT", left: "1", right: "'01', '1'", key: "a.id+0", expected: ["1"] },
  { type: "NUMERIC", left: "'01'", right: "1, 2", key: "a.id||''", expected: [1] },
  { type: "BLOB", left: "'1'", right: "1, '1'", key: "a.id||''", expected: ["1"] },
  { type: "REAL", left: "1", right: "1.0, 2.0", key: "a.id+0", expected: [new Number(1)] },
  { type: "INTEGER", left: "9007199254740993", right: "9007199254740993, 9007199254740992", key: "a.id+0", expected: [9007199254740993n] },
  { type: "BLOB", left: "x'0102'", right: "x'0102', x'0103'", key: "CAST(a.id AS BLOB)", expected: [new Uint8Array([1, 2])] },
  { type: "TEXT COLLATE NOCASE", left: "'A'", right: "'a', 'B'", key: "a.id||''", expected: ["a"] },
  { type: "TEXT COLLATE RTRIM", left: "'a'", right: "'a  ', 'b'", key: "a.id||''", expected: ["a  "] },
  { type: "TEXT", left: "'A'", right: "'a', 'B'", key: "(a.id||'') COLLATE NOCASE", expected: ["a"] }
]) {
  test(`outer expression join applies ${type} comparison for ${key} (${left})`, () => {
    const db = new SqliteDatabase();
    db.exec(`CREATE TABLE a(id); CREATE TABLE b(id ${type});
      INSERT INTO a VALUES (${left}); INSERT INTO b VALUES (${right.split(", ").join("),(")});`);
    for (const condition of [`b.id=${key}`, `${key}=b.id`]) {
      assert.deepEqual(db.exec(`SELECT b.id FROM a JOIN b ON ${condition}`)[0]!.rows,
        expected.map(value => [value]), condition);
    }
  });
}

test("outer expressions resolve unqualified columns and all preceding sources", () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE a(x INT); CREATE TABLE b(y INT); CREATE TABLE c(z INT); INSERT INTO a VALUES(1); INSERT INTO b VALUES(2); INSERT INTO c VALUES(3)");
  assert.deepEqual(db.exec("SELECT z FROM a JOIN b ON y=x+1 JOIN c ON z=a.x+b.y")[0]!.rows, [[3]]);
  assert.deepEqual(db.exec("SELECT z FROM a JOIN c ON z=CASE WHEN x=1 THEN x+2 ELSE NULL END")[0]!.rows, [[3]]);
});

test("expression keys retain rowid affinity and derived source metadata", () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE a(id TEXT); CREATE TABLE b(value); INSERT INTO a VALUES('01'); INSERT INTO b VALUES('match')");
  assert.deepEqual(db.exec("SELECT b.value FROM a JOIN b ON b.rowid=a.id||''")[0]!.rows, [["match"]]);
  assert.deepEqual(db.exec("SELECT b.value FROM (SELECT id FROM a) a JOIN b ON b.rowid=CAST(a.id AS NUMERIC)")[0]!.rows, [["match"]]);
});

test("expression hash keys preserve explicit collation precedence and NOCASE NUL equality", () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE a(id TEXT COLLATE NOCASE); CREATE TABLE b(id TEXT COLLATE BINARY); INSERT INTO a VALUES('A'); INSERT INTO b VALUES('a')");
  assert.deepEqual(db.exec("SELECT b.id FROM a JOIN b ON (a.id||'')=b.id")[0]!.rows, []);
  assert.deepEqual(db.exec("SELECT b.id FROM a JOIN b ON (a.id||'')=b.id COLLATE NOCASE")[0]!.rows, [["a"]]);
  db.exec("DELETE FROM a; DELETE FROM b; INSERT INTO a VALUES('a'||char(0)||'x'); INSERT INTO b VALUES('A'||char(0)||'y'),('A'||char(0)||'yy')");
  assert.deepEqual(db.exec("SELECT b.id FROM a JOIN b ON b.id=(a.id||'') COLLATE NOCASE")[0]!.rows, [["A\0y"]]);
});

test("pure outer expression joins preserve unmatched rows with empty sources", () => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE a(id INT); CREATE TABLE b(id INT); INSERT INTO a VALUES(1),(NULL)");
  assert.deepEqual(db.exec("SELECT a.id,b.id FROM a FULL JOIN b ON b.id=a.id+1")[0]!.rows, [[1, null], [null, null]]);
  assert.deepEqual(db.exec("SELECT a.id,b.id FROM b RIGHT JOIN a ON a.id=b.id+1")[0]!.rows, [[1, null], [null, null]]);
  db.exec("INSERT INTO b VALUES(2),(2),(9)");
  assert.deepEqual(db.exec("SELECT a.id,b.id FROM a FULL JOIN b ON b.id=a.id+1")[0]!.rows,
    [[1, 2], [1, 2], [null, null], [null, 9]]);
});

test("volatile, subquery and cross-side expressions retain candidate evaluation", (t) => {
  const db = new SqliteDatabase();
  db.exec("CREATE TABLE t(id INT); INSERT INTO t VALUES(1),(2),(3)");
  const random = t.mock.method(Math, "random", () => 0.5);
  assert.deepEqual(db.exec("SELECT count(*) FROM t a JOIN t b ON b.id=a.id+random()")[0]!.rows, [[3]]);
  assert.equal(random.mock.callCount(), 9);
  assert.deepEqual(db.exec("SELECT count(*) FROM t a JOIN t b ON b.id=a.id+b.id-1")[0]!.rows, [[3]]);
  assert.deepEqual(db.exec("SELECT count(*) FROM t a JOIN t b ON b.id=(SELECT a.id+1)")[0]!.rows, [[2]]);
  assert.deepEqual(db.exec("SELECT count(*) FROM t a JOIN t b ON b.id=a.id+1 OR b.id=1")[0]!.rows, [[5]]);
});

test("expression joins retain row limits and cooperative cancellation", async () => {
  const db = new SqliteDatabase(10);
  db.exec("CREATE TABLE t(id INT); INSERT INTO t VALUES(1),(1),(1),(1)");
  assert.throws(() => db.exec("SELECT * FROM t a JOIN t b ON b.id=a.id+0"), { message: "maxRows limit exceeded" });
  const controller = new AbortController();
  const large = new SqliteDatabase();
  large.exec(`CREATE TABLE t(id INT); INSERT INTO t VALUES ${Array.from({ length: 1024 }, (_, i) => `(${i})`).join(",")}`);
  const running = large.executeStatementAsync("SELECT count(*) FROM t a JOIN t b ON b.id=a.id+1", controller.signal);
  queueMicrotask(() => controller.abort(new Error("cancel join")));
  await assert.rejects(running, { message: "cancel join" });
});
