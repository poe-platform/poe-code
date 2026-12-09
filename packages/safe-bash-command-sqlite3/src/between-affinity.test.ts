import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import cases from "./between-affinity-cases.json" with {type: "json"};

// SQLite 3.51.0 / 3.53.4 native references for BETWEEN comparison affinity and collation.
for (const item of cases) test(`sqlite3 BETWEEN affinity: ${item.args[0]} ${item.args.at(-1)}`, async () => {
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
