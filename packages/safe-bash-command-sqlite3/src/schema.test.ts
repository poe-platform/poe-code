import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import cases from "./schema-cases.json" with {type: "json"};

async function run(fs: ReturnType<typeof createMemoryFuseFileSystem>, input: string, path = ":memory:", maxRows = Infinity) {
  let stdout = "", stderr = "";
  const result = await createSqlite3Command({limits: {maxRows}}).execute({
    command: "sqlite3", ...createCommandArguments([path]), cwd: "/", env: {}, fs: fs,
    stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  return {code: result.exitCode, stdout, stderr};
}

for (const c of cases) test(`sqlite schema matches native: ${c.name}`, async () => {
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(c.input), [":memory:"]), c.stdout);
  assert.deepEqual(await run(createMemoryFuseFileSystem(), c.input), {code: 0, stdout: c.stdout, stderr: ""});
});

test("sqlite schema preserves creation order after binary reopen and further DDL", async () => {
  const fs = createMemoryFuseFileSystem();
  const setup = "CREATE TABLE zebra(n UNIQUE); INSERT INTO zebra VALUES(7); CREATE INDEX idx ON zebra(n); CREATE TABLE ab(n);\n";
  assert.equal((await run(fs, setup, "/db")).code, 0);
  const result = await run(fs, "CREATE TABLE newest(n);\n.schema\n", "/db");
  assert.deepEqual(result, {code: 0, stdout: "CREATE TABLE zebra(n UNIQUE);\nCREATE INDEX idx ON zebra(n);\nCREATE TABLE ab(n);\nCREATE TABLE newest(n);\n", stderr: ""});
});

test("sqlite schema does not generate view rows or consume their row budget", async () => {
  const input = "CREATE VIEW v AS SELECT value FROM generate_series(1,3);\n.schema\n";
  assert.deepEqual(await run(createMemoryFuseFileSystem(), input, ":memory:", 1), {
    code: 0,
    stdout: "CREATE VIEW v AS SELECT value FROM generate_series(1,3)\n/* v(value) */;\n",
    stderr: "",
  });
});

test("sqlite schema shows renamed foreign keys after reopening and rollback", async () => {
  const fs = createMemoryFuseFileSystem();
  assert.equal((await run(fs, "CREATE TABLE parent(id INTEGER PRIMARY KEY); CREATE TABLE child(id REFERENCES parent(id)); ALTER TABLE parent RENAME TO renamed;", "/db")).code, 0);
  const expected = 'CREATE TABLE IF NOT EXISTS "renamed"(id INTEGER PRIMARY KEY);\nCREATE TABLE child(id REFERENCES "renamed"(id));\n';
  assert.deepEqual(await run(fs, ".schema\n", "/db"), {code: 0, stdout: expected, stderr: ""});
  assert.deepEqual(await run(fs, "BEGIN; ALTER TABLE renamed RENAME TO discarded; ROLLBACK;\n.schema\n", "/db"), {code: 0, stdout: expected, stderr: ""});
});

test("temporary schema replay leaves the main catalog empty", async () => {
  const input = 'CREATE TEMP TABLE "scratch space"(v); CREATE INDEX ix ON "scratch space"(v); CREATE TEMP TRIGGER tr AFTER INSERT ON "scratch space" BEGIN SELECT 1; END;\n.schema\n';
  const sync = evalSyncSqlite3(new TextEncoder().encode(input), [":memory:"])!;
  const asyncResult = await run(createMemoryFuseFileSystem(), input);
  assert.deepEqual(asyncResult, {code: 0, stdout: sync, stderr: ""});
  const replay = sync + "SELECT count(*) FROM sqlite_master; SELECT type,name FROM sqlite_temp_master ORDER BY type,name;\n";
  const expected = "0\nindex|ix\ntable|scratch space\ntrigger|tr\n";
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(replay), [":memory:"]), expected);
  assert.deepEqual(await run(createMemoryFuseFileSystem(), replay), {code: 0, stdout: expected, stderr: ""});
});
