import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSqlite3Command, evalSyncSqlite3 } from "./index.js";
import cases from "./iif-condition-pairs-cases.json" with { type: "json" };

// Expected output and errors captured from native SQLite 3.50.4.
for (const item of cases) test(`sqlite IIF/IF: ${item.name}`, async () => {
  const sql = item.setup + item.query;
  let stdout = "", stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(sql), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, item.error ? 1 : 0);
  assert.equal(stdout, item.stdout);
  if (item.error) assert.ok(stderr.includes(item.error), stderr);
  else {
    assert.equal(stderr, "");
    assert.equal(evalSyncSqlite3(new TextEncoder().encode(sql), [":memory:"]), item.stdout);
  }
});
