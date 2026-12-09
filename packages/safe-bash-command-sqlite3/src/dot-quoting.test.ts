import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";

for (const [script, expected] of [
  [".print hello;;", "hello;\n"],
  [".print x;y", "x;y\n"],
  [".print;", "\n"],
  [".print -- comment /* literal */ ;", "-- comment /* literal */\n"],
  [String.raw`.print "a\"b"` + "\nSELECT 1;\n.print -- comment /* literal */ ;\nSELECT 2;", 'a"b\n1\n-- comment /* literal */\n2\n'],
] as const) test(`sqlite dot lines preserve semicolons and comment text: ${script}`, async () => {
  const stdout: Uint8Array[] = [];
  let stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(script), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout.push(bytes.slice());}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, Buffer.concat(stdout).toString(), stderr], [0, expected, ""]);
  const sync = evalSyncSqlite3(new TextEncoder().encode(script), [":memory:"]);
  if (sync !== undefined) assert.equal(sync, expected);
});
