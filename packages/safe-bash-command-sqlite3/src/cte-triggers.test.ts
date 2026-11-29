import assert from "node:assert/strict";
import test from "node:test";
import {SqliteDatabase} from "./engine.js";
import cases from "./cte-trigger-cases.json" with {type: "json"};

for (const item of cases) test(`sqlite trigger CTE boundary: ${item.name}`, () => {
  const database = new SqliteDatabase();
  database.exec(item.setup);
  const reopened = new SqliteDatabase();
  reopened.loadFromBytes(database.serializeToBytes());
  for (const db of [database, reopened]) {
    const output = db.exec(item.statement + item.check).flatMap(result => result.rows)
      .map(row => row.join("|") + "\n").join("");
    assert.equal(output, item.stdout);
  }
});
