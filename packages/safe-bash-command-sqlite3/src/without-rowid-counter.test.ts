import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncSqlite3 } from "./index.js";
import cases from "./without-rowid-counter-cases.json" with { type: "json" };

// Expectations captured from native SQLite 3.51.0.
for (const item of cases) test(`sqlite WITHOUT ROWID preserves last_insert_rowid: ${item.name}`, () => {
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), [":memory:"]), item.stdout);
});

for (const withoutRowid of [true, false]) test(`sqlite import rowid counter: WITHOUT ROWID=${withoutRowid}`, () => {
  const input = `CREATE TABLE p(x); INSERT INTO p(rowid,x) VALUES(41,0);
CREATE TABLE t(id TEXT PRIMARY KEY, x)${withoutRowid ? " WITHOUT ROWID" : ""};
.import /input t
SELECT last_insert_rowid(), changes(), total_changes();
SELECT * FROM t ORDER BY id;
`;
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(input), [":memory:"],
    () => new TextEncoder().encode("a|1\nb|2\n")), `${withoutRowid ? 41 : 2}|1|3\na|1\nb|2\n`);
});
