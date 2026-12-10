import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import cases from "./dump-temporary-cases.json" with {type: "json"};

function assertDump(stdout: string, item: typeof cases[number]) {
  for (const name of ["transient", "temp_idx", "temp_on_keep", "temp_seq", "sqlite_parameters", "@hidden"]) {
    assert.ok(!stdout.includes(name), stdout);
  }
  const setup = item.name.includes("--data-only") ? "CREATE TABLE keep(v);\n" : "";
  const inspect = "\nSELECT name FROM sqlite_master ORDER BY name;\n";
  assert.equal(evalSyncSqlite3(undefined, [":memory:", setup + stdout + inspect]),
    evalSyncSqlite3(undefined, [":memory:", setup + item.stdout + inspect]));
  if (!item.name.endsWith("transient") && !item.name.endsWith("sqlite_parameters")) {
    assert.equal(evalSyncSqlite3(undefined, [":memory:", setup + stdout + "\nSELECT * FROM keep;"]), "7\n");
  }
}

for (const item of cases) {
  test(`sync SQLite omits temporary objects from ${item.name}`, () => {
    assertDump(evalSyncSqlite3(undefined, [":memory:", item.sql])!, item);
  });
  test(`async SQLite omits temporary objects from ${item.name}`, async () => {
    let stdout = "", stderr = "";
    const result = await createSqlite3Command().execute({
      command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(item.sql), signal: new AbortController().signal,
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.deepEqual([result.exitCode, stderr], [0, ""]);
    assertDump(stdout, item);
  });
}
