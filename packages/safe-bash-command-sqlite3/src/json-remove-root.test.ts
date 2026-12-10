import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import cases from "./json-remove-root-cases.json" with {type: "json"};

// SQLite 3.51.0 native reference: root removal returns SQL NULL.
for (const item of cases) test(`sqlite3 JSON root removal: ${item.args[0]} ${item.args.at(-1)}`, async () => {
  let stdout = "", stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments(item.args),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [item.exitCode, item.stdout, item.stderr]);
  if (item.exitCode === 0) assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), item.args), item.stdout);
  else assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), item.args), undefined);
});

test("sqlite3 evaluates later arguments when removing the root", () => {
  for (const path of ["'$'", "NULL"]) {
    assert.equal(evalSyncSqlite3(new Uint8Array(), ["-quote", ":memory:", `SELECT json_remove('[1,2]',${path},abs(-9223372036854775808));`]), undefined);
  }
});
