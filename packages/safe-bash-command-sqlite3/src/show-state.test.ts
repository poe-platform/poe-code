import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";

for (const [input, width] of [
  [".show\n", ""],
  [".width 4 -5 0\n.show\n", "4 -5 0 "],
  [".width 4 -5\n.width\n.show\n", ""],
  [".width 4 -5\n.width 2\n.show\n", "2 "],
] as const) test(`sqlite .show reports widths: ${JSON.stringify(input)}`, async () => {
  const sync = evalSyncSqlite3(new TextEncoder().encode(input), [":memory:"]);
  assert.ok(sync);
  assert.ok(sync.split("\n").includes(`       width: ${width}`), sync);
  assert.ok(sync.split("\n").includes("    filename: :memory:"), sync);
  let stdout = "", stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {},
    fs: createMemoryFileSystem().fuse!, stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [0, sync, ""]);
});

for (const [args, input, filename] of [
  [[], ".show\n", ":memory:"],
  [["relative.db"], ".show\n", "relative.db"],
  [["/absolute.db"], ".show\n", "/absolute.db"],
  [[":memory:"], ".open another.db\n.show\n", "another.db"],
  [["relative.db"], ".open\n.show\n", ""],
] as const) test(`sqlite .show reports filename ${filename}: ${args.join(" ")}`, async () => {
  let stdout = "", stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments([...args]), cwd: "/", env: {},
    fs: createMemoryFileSystem().fuse!, stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stderr], [0, ""]);
  assert.ok(stdout.split("\n").includes(`    filename: ${filename}`), stdout);
});
