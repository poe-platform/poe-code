import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import cases from "./temporary-view-cases.json" with {type: "json"};

for (const item of cases) test(`temporary views: ${item.name}`, async () => {
  let stdout = "", stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments([":memory:"]),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(item.sql), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout], [item.exitCode, item.stdout]);
  if (item.error) assert.ok(stderr.includes(item.error), stderr);
  else assert.equal(stderr, "");
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.sql), [":memory:"]), item.exitCode ? undefined : item.stdout);
});

test("synchronous dumps omit temporary views", () => {
  assert.equal(evalSyncSqlite3(new TextEncoder().encode("CREATE TEMP VIEW hidden AS SELECT 42;\n.dump\n"), [":memory:"]), "PRAGMA foreign_keys=OFF;\nBEGIN TRANSACTION;\nCOMMIT;\n");
});
