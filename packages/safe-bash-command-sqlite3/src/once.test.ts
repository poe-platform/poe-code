import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command} from "./index.js";
import cases from "./once-cases.json" with {type: "json"};

// Full-script stdout and files captured from the native SQLite shell.
for (const item of cases) test(`sqlite once: ${item.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  for (const [path, content] of Object.entries(item.inputs ?? {})) await writeFuseFile(fs, `/${path}`, new TextEncoder().encode(content));
  let stdout = "", stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {}, fs: fs,
    stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [0, item.stdout, ""]);
  for (const [path, expected] of Object.entries(item.files)) {
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/${path}`)), expected, path);
  }
  await assert.rejects(statFusePath(fs, "/stdout"), {code: "ENOENT"});
});
