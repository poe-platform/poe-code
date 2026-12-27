import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {SqliteDatabase} from "./engine.js";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";

// Native SQLite uses the declared INTEGER PRIMARY KEY name for hidden rowids.
for (const definition of ["id INTEGER PRIMARY KEY", '"ItemId" INTEGER PRIMARY KEY', "id INT PRIMARY KEY", "id TEXT"]) {
  for (const reference of ["rowid", "_rowid_", "oid", "ROWID", "i._rowid_", "main.i.OID"]) {
    for (const mode of ["json", "list"]) {
      test(`rowid result names: ${definition}, ${reference}, ${mode}`, async () => {
        const primary = definition.includes("INTEGER");
        const name = primary ? definition.includes("ItemId") ? "ItemId" : "id" : "rowid";
        const value = primary ? 7 : 1;
        const sql = `CREATE TABLE items(${definition}, value); INSERT INTO items VALUES(7,42); SELECT ${reference} FROM items AS i;`;
        const args = ["-header", `-${mode}`, ":memory:", sql];
        const expected = mode === "json" ? `[{"${name}":${value}}]\n` : `${name}\n${value}\n`;
        const fs = createMemoryFuseFileSystem();
        let stdout = "", stderr = "";
        try {
          const result = await createSqlite3Command().execute({
            command: "sqlite3", ...createCommandArguments(args), cwd: "/", env: {}, fs,
            stdin: toByteSource(""), signal: new AbortController().signal,
            stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
            stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
          });
          assert.deepEqual([result.exitCode, stdout, stderr], [0, expected, ""]);
          assert.equal(evalSyncSqlite3(new Uint8Array(), args), expected);
        } finally {
          await fs.destroy();
        }
      });
    }
  }
}

for (const reference of ["rowid", "_rowid_", "oid"]) {
  test(`rowid names preserve aliases, expressions and source bindings: ${reference}`, () => {
    const db = new SqliteDatabase();
    db.exec("CREATE TABLE items(id INTEGER PRIMARY KEY,value); INSERT INTO items VALUES(7,42);");
    assert.deepEqual(db.executeStatement(`SELECT ${reference} AS stable, ${reference} AS "", ${reference}+0, * FROM items;`), {
      columns: ["stable", "", `${reference}+0`, "id", "value"], rows: [[7, 7, 7, 7, 42]],
    });
    for (const sql of [
      `SELECT * FROM (SELECT ${reference} FROM items);`,
      `SELECT ${reference} FROM (SELECT ${reference} FROM items);`,
      `WITH x AS (SELECT ${reference} FROM items) SELECT * FROM x;`,
      `WITH x AS (SELECT ${reference} FROM items) SELECT ${reference} FROM x;`,
      `CREATE VIEW v AS SELECT ${reference} FROM items; SELECT * FROM v;`,
      `CREATE TABLE copied AS SELECT ${reference} FROM items; SELECT * FROM copied;`,
    ]) assert.deepEqual(db.exec(sql).at(-1), {columns: [reference], rows: [[7]]});
    assert.deepEqual(db.executeStatement(`SELECT ${reference} FROM items WHERE 0;`), {columns: ["id"], rows: []});
    for (const tail of ["", " ORDER BY 1 LIMIT 1"]) {
      assert.deepEqual(db.executeStatement(`SELECT ${reference} FROM items UNION SELECT 7${tail};`), {
        columns: ["id"], rows: [[7]],
      });
    }
  });

  test(`declared ${reference} shadows the hidden rowid`, () => {
    const db = new SqliteDatabase();
    db.exec(`CREATE TABLE items("${reference.toUpperCase()}" TEXT, id INTEGER PRIMARY KEY); INSERT INTO items VALUES('shadow',7);`);
    assert.deepEqual(db.executeStatement(`SELECT ${reference}, i.${reference} FROM items AS i;`), {
      columns: [reference.toUpperCase(), reference.toUpperCase()], rows: [["shadow", "shadow"]],
    });
    const hidden = reference === "rowid" ? "_rowid_" : "rowid";
    assert.deepEqual(db.executeStatement(`SELECT ${hidden} FROM items;`), {columns: ["id"], rows: [[7]]});
    db.exec(`CREATE TABLE other(value); INSERT INTO other VALUES(99);`);
    assert.deepEqual(db.executeStatement(`SELECT ${reference}, other.oid FROM other CROSS JOIN items;`), {
      columns: [reference.toUpperCase(), "rowid"], rows: [["shadow", 1]],
    });
  });
}
