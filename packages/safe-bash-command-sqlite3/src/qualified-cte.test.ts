import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {SqliteDatabase} from "./engine.js";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import cases from "./qualified-cte-cases.json" with {type: "json"};

const setup = "CREATE TABLE source(n); INSERT INTO source VALUES('Ada'),('Bob'); CREATE TABLE other(n); INSERT INTO other VALUES(7);";

async function run(fs: ReturnType<typeof createMemoryFuseFileSystem>, input: string) {
  let stdout = "", stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments(["/db"]), cwd: "/", env: {}, fs: fs,
    stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  return {code: result.exitCode, stdout, stderr};
}

for (const c of cases) {
  const stdout = c.rows.map(row => row.join("|") + "\n").join("");
  test(`schema-qualified CTE lookup matches native SQLite: ${c.name}`, () => {
    const db = new SqliteDatabase(200);
    db.exec(setup);
    assert.deepEqual(db.exec(c.sql)[0]!.rows, c.rows);
    assert.equal(evalSyncSqlite3(undefined, [":memory:", `${setup} ${c.sql}`]), stdout);
    assert.deepEqual(db.exec("SELECT n FROM source")[0]!.rows, [["Ada"], ["Bob"]]);
  });

  test(`schema-qualified CTE view survives schema inspection and reopening: ${c.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const view = `CREATE VIEW report(${c.rows[0]!.map((_, index) => `c${index}`).join(",")}) AS ${c.sql}`;
    assert.deepEqual(await run(fs, `${setup} ${view}; SELECT * FROM report;`), {code: 0, stdout, stderr: ""});
    const schema = await run(fs, ".schema\n");
    assert.equal(schema.code, 0);
    assert.equal(schema.stderr, "");
    assert.ok(schema.stdout.includes("CREATE TABLE source(n)"));
    assert.ok(schema.stdout.includes(view));
    assert.deepEqual(await run(fs, "SELECT * FROM report; SELECT n FROM source; SELECT type,name FROM sqlite_master ORDER BY name;"), {
      code: 0, stdout: `${stdout}Ada\nBob\ntable|other\nview|report\ntable|source\n`, stderr: ""
    });
  });
}

for (const [query, expected] of [
  ["SELECT main.sqlite_master.name FROM sqlite_master WHERE name='source'", "source\n"],
  ["SELECT main.sqlite_schema.name FROM main.sqlite_schema WHERE name='source'", "source\n"],
  ["SELECT main.j.value FROM json_each('[1,2]') AS j", "1\n2\n"],
  ["WITH sqlite_master AS (SELECT 9 AS name) SELECT main.sqlite_master.name FROM main.sqlite_master WHERE name='source'", "source\n"]
]) test(`schema-qualified columns retain catalog and table-function lookup: ${query}`, () => {
  assert.equal(evalSyncSqlite3(undefined, [":memory:", `${setup} ${query}`]), expected);
});

test("a dotted CTE identifier cannot shadow a schema-qualified source", () => {
  assert.equal(evalSyncSqlite3(undefined, [":memory:", `${setup} WITH "main.source" AS (SELECT n FROM other) SELECT n FROM main.source`]), "Ada\nBob\n");
  assert.equal(evalSyncSqlite3(undefined, [":memory:", `${setup} WITH "main.source" AS (SELECT n FROM other) SELECT n FROM "main.source"`]), "7\n");
});
