import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncSqlite3 } from "./index.js";
import cases from "./trigger-counters-cases.json" with { type: "json" };

// Expectations captured from native SQLite 3.51.0.
for (const item of cases) test(`sqlite trigger counters: ${item.name}`, () => {
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), [":memory:"]), item.stdout);
});

test("sqlite changes is local to each trigger while total_changes includes its writes", () => {
  const input = `CREATE TABLE t(x);
CREATE TABLE log(n,c,r);
CREATE TRIGGER ti AFTER INSERT ON t BEGIN
  INSERT INTO log VALUES(new.x,changes(),last_insert_rowid());
  INSERT INTO log VALUES(new.x,changes(),last_insert_rowid());
END;
INSERT INTO t VALUES(5),(6);
SELECT changes(),total_changes(),last_insert_rowid();
SELECT * FROM log;
`;
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(input), [":memory:"]),
    "2|6|2\n5|0|1\n5|1|1\n6|0|2\n6|1|3\n");
});
