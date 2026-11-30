import assert from "node:assert/strict";
import test from "node:test";
import { SqliteDatabase } from "./engine.js";

for (const withoutRowId of [false, true]) {
  for (const priorRowid of [0, 42]) {
    for (const method of ["insert", "import", "async import"]) {
      test(`last_insert_rowid: ${method}, WITHOUT ROWID=${withoutRowId}, prior=${priorRowid}`, async () => {
        const db = new SqliteDatabase();
        db.exec("CREATE TABLE prior(id INTEGER PRIMARY KEY);");
        if (priorRowid) db.exec(`INSERT INTO prior VALUES(${priorRowid});`);
        db.exec(`CREATE TABLE t(id INT PRIMARY KEY, x)${withoutRowId ? " WITHOUT ROWID" : ""};`);
        if (method === "insert") {
          db.exec("INSERT INTO t VALUES(10,1),(20,2);");
        } else if (method === "import") {
          assert.equal(db.bulkImportRows("t", [["10", "1"], ["20", "2"]]), true);
        } else {
          async function* rows() {
            yield ["10", "1"];
            yield ["20", "2"];
          }
          assert.equal(await db.bulkImportRowsAsync("t", rows(), new AbortController().signal), true);
        }
        assert.deepEqual(db.exec("SELECT last_insert_rowid(), count(*) FROM t;")[0]!.rows,
          [[withoutRowId ? priorRowid : 2, 2]]);
        db.exec("INSERT INTO prior VALUES(99);");
        assert.deepEqual(db.exec("SELECT last_insert_rowid();")[0]!.rows, [[99]]);
      });
    }
  }
}
