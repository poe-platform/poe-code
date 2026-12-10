import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command} from "./index.js";

for (const [script, expected] of [
  [".output /result\n.print first\n.print second\n", "first\nsecond\n"],
  [".output /result\n.print first\n.output /result\n.print second\n", "second\n"],
  [".output /result\n", ""],
  [".once /result\n", ""],
  [".once /result\n.print first\n", "first\n"],
]) test(`SQLite opens and truncates redirected output: ${JSON.stringify(script)}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/result", new TextEncoder().encode("old\n"));
  let stdout = "", stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {}, fs: fs,
    stdin: toByteSource(script!), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [0, "", ""]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/result")), expected);
});
