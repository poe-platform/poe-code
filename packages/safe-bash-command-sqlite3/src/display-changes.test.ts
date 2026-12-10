import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import cases from "./display-changes-cases.json" with {type: "json"};

// Expected results captured from native SQLite.
for (const item of cases) test(`sqlite3 display changes: ${item.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments(item.args),
    cwd: "/", env: {}, fs: fs, stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [item.exitCode, item.stdout, item.stderr]);
  for (const [path, content] of Object.entries(item.files ?? {})) {
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/${path}`)), content);
  }
  // The sync fast path falls back when diagnostics or output files are needed.
  const sync = evalSyncSqlite3(new TextEncoder().encode(item.input), item.args);
  assert.equal(sync, item.exitCode === 0 && !item.stderr && !item.files ? item.stdout : undefined);
});
