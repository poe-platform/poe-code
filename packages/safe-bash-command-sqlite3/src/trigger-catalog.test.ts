import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import cases from "./trigger-catalog-cases.json" with {type: "json"};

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

for (const c of cases) test(`sqlite trigger catalog matches native: ${c.name}`, async () => {
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(c.input), [":memory:"]), c.stdout);
  assert.deepEqual(await run(createMemoryFuseFileSystem(), c.input), {code: 0, stdout: c.stdout, stderr: ""});
  const fs = createMemoryFuseFileSystem();
  assert.deepEqual(await run(fs, c.input, "/db"), {code: 0, stdout: c.stdout, stderr: ""});
  assert.deepEqual(await run(fs, "SELECT name,tbl_name,rootpage,sql FROM sqlite_schema WHERE type='trigger' ORDER BY name; SELECT count(*) FROM sqlite_temp_schema WHERE type='trigger';", "/db"), {code: 0, stdout: c.reopened, stderr: ""});
});

test("trigger catalog stays current after reopening and changing the schema", async () => {
  const fs = createMemoryFuseFileSystem();
  const setup = "CREATE TABLE t(n); CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT 1; END;";
  assert.deepEqual(await run(fs, setup, "/db"), {code: 0, stdout: "", stderr: ""});
  const input = "BEGIN; DROP TRIGGER tr; ROLLBACK; ALTER TABLE t RENAME TO renamed; SELECT name,tbl_name FROM sqlite_schema WHERE type='trigger'; DROP TRIGGER tr; CREATE TRIGGER replacement AFTER INSERT ON renamed BEGIN SELECT 2; END; SELECT name,tbl_name FROM sqlite_master WHERE type='trigger';";
  assert.deepEqual(await run(fs, input, "/db"), {code: 0, stdout: "tr|renamed\nreplacement|renamed\n", stderr: ""});
  assert.deepEqual(await run(fs, "SELECT name,tbl_name FROM sqlite_schema WHERE type='trigger';", "/db"), {code: 0, stdout: "replacement|renamed\n", stderr: ""});
});
