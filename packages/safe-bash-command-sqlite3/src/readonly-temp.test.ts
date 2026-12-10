import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3, type Sqlite3CommandsOptions} from "./index.js";
import {SqliteDatabase} from "./engine.js";
import cases from "./readonly-temp-cases.json" with {type: "json"};

const seed = new SqliteDatabase();
seed.exec("CREATE TABLE t(v); INSERT INTO t VALUES(7); CREATE VIEW kept AS SELECT v FROM t; CREATE INDEX kept_ix ON t(v);");
const bytes = seed.serializeToBytes();

for (const mode of ["async", "injected", "opaque", "sync"]) {
  for (const item of cases) test(`readonly ${mode}: ${item.name}`, async () => {
    if (mode === "sync") {
      const writes: string[] = [];
      assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.sql), ["-readonly", "/db"], () => bytes,
        path => {writes.push(path); return true;}), item.errors ? undefined : item.stdout);
      assert.deepEqual(writes, []);
      if (!item.errors) assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.sql), ["-readonly", "/db"], () => bytes), item.stdout);
      return;
    }
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/db", bytes);
    const options: Sqlite3CommandsOptions = {engine: mode === "async" ? undefined : ({readonly}) => {
      assert.equal(readonly, true);
      const engine = new SqliteDatabase();
      return mode === "injected" ? engine : {
        executeStatement: engine.executeStatement.bind(engine),
        loadFromBytes: engine.loadFromBytes.bind(engine),
        serializeToBytes: engine.serializeToBytes.bind(engine),
      };
    }};
    let stdout = "", stderr = "";
    const result = await createSqlite3Command(options).execute({
      command: "sqlite3", ...createCommandArguments(["-readonly", "/db"]), cwd: "/", env: {}, fs: fs,
      stdin: toByteSource(item.sql), signal: new AbortController().signal,
      stdout: {async write(chunk) {stdout += new TextDecoder().decode(chunk);}},
      stderr: {async write(chunk) {stderr += new TextDecoder().decode(chunk);}},
    });
    assert.deepEqual([result.exitCode, stdout, stderr], [item.errors ? 1 : 0, item.stdout, "Error: attempt to write a readonly database\n".repeat(item.errors)]);
    assert.deepEqual(await readFuseFile(fs, "/db"), bytes);
  });
}

test("readonly temporary parameter bindings and .open preserve main", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/db", bytes);
  let stdout = "", stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {}, fs: fs,
    stdin: toByteSource(".open --readonly /db\n.parameter set @value 3\nCREATE TEMP TABLE scratch(v); INSERT INTO scratch VALUES(@value); SELECT v FROM scratch;\n.open --readonly /db\nSELECT count(*) FROM temp.sqlite_schema; SELECT v FROM t;\n"),
    signal: new AbortController().signal,
    stdout: {async write(chunk) {stdout += new TextDecoder().decode(chunk);}},
    stderr: {async write(chunk) {stderr += new TextDecoder().decode(chunk);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [0, "3\n0\n7\n", ""]);
  assert.deepEqual(await readFuseFile(fs, "/db"), bytes);
});
