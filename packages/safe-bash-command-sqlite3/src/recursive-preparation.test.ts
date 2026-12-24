import assert from "node:assert/strict";
import test from "node:test";
import { SqliteDatabase } from "./engine.js";

for (const { name, sql, rows } of [
  {
    name: "aliases in predicates and correlated scalar subqueries",
    sql: `WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL
      SELECT (SELECT x+1) AS next FROM n WHERE next<=4) SELECT * FROM n`,
    rows: [[1], [2], [3], [4]]
  },
  {
    name: "source columns take precedence over projection aliases",
    sql: `WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL
      SELECT x+1 AS x FROM n WHERE x<4) SELECT * FROM n`,
    rows: [[1], [2], [3], [4]]
  },
  {
    name: "multiple recursive members retain independent projections",
    sql: `WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL
      SELECT x+1 FROM n WHERE x<2 UNION ALL SELECT x+2 FROM n WHERE x<2)
      SELECT * FROM n`,
    rows: [[1], [2], [3]]
  },
  {
    name: "recursive joins evaluate every changing row",
    sql: `WITH RECURSIVE edges(a,b) AS (VALUES(1,2),(1,3),(2,4)),
      n(x) AS (VALUES(1) UNION ALL SELECT b FROM n JOIN edges ON x=a)
      SELECT * FROM n`,
    rows: [[1], [2], [3], [4]]
  },
  {
    name: "distinct recursive projections still deduplicate",
    sql: `WITH RECURSIVE seeds(y) AS (VALUES(1),(1)),
      n(x) AS (VALUES(1) UNION ALL SELECT DISTINCT x+y FROM n,seeds WHERE x<3)
      SELECT * FROM n`,
    rows: [[1], [2], [3]]
  },
  {
    name: "recursive wildcards retain source collation",
    sql: `WITH RECURSIVE n(x) AS (SELECT 'a' COLLATE NOCASE UNION ALL
      SELECT n.* FROM n WHERE x='A' LIMIT 3) SELECT * FROM n`,
    rows: [["a"], ["a"], ["a"]]
  }
]) {
  test(`prepared recursion: ${name}`, async () => {
    const db = new SqliteDatabase(20);
    assert.deepEqual(db.exec(sql)[0]!.rows, rows);
    assert.deepEqual((await db.executeStatementAsync(sql, new AbortController().signal))!.rows, rows);
  });
}

test("recursive preparation does not retain parameters across statements", () => {
  const db = new SqliteDatabase(20);
  const sql = `WITH RECURSIVE n(x) AS (VALUES(?) UNION ALL SELECT x+1 FROM n WHERE x<?) SELECT * FROM n`;
  assert.deepEqual(db.executeStatement(sql, [1, 3])!.rows, [[1], [2], [3]]);
  assert.deepEqual(db.executeStatement(sql, [5, 6])!.rows, [[5], [6]]);
});

test("prepared recursion checks row limits and can be cancelled during execution", async () => {
  const sql = "WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n) SELECT * FROM n";
  assert.throws(() => new SqliteDatabase(4).exec(sql), { message: "maxRows limit exceeded" });
  const signal = new AbortController();
  const running = new SqliteDatabase().executeStatementAsync(sql, signal.signal);
  queueMicrotask(() => signal.abort(new Error("cancel recursive query")));
  await assert.rejects(running, { message: "cancel recursive query" });
});

test("prepared recursion reevaluates volatile expressions for each row", (t) => {
  const random = t.mock.method(Math, "random", () => 0.75);
  const sql = `WITH RECURSIVE n(x,r) AS (VALUES(1,0) UNION ALL
    SELECT x+1,random() FROM n WHERE x<4 AND random()>0) SELECT x FROM n`;
  assert.deepEqual(new SqliteDatabase(20).exec(sql)[0]!.rows, [[1], [2], [3], [4]]);
  assert.equal(random.mock.callCount(), 6);
});
