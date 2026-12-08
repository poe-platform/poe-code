import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import cases from "./tcl-cases.json" with {type: "json"};

for (const [index, item] of cases.entries()) test(`Tcl native fixture ${index} in sync and async execution`, async () => {
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), item.args), item.stdout);
  let stdout = "", stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments(item.args), cwd: "/", env: {},
    fs: createMemoryFileSystem().fuse!, stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder("utf-8", {ignoreBOM: true}).decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [item.exitCode, item.stdout, item.stderr]);
});

test("Tcl output limits count expanded octal bytes", async () => {
  for (const maxOutputBytes of [6, 7]) {
    let stdout = "", stderr = "";
    const result = await createSqlite3Command({limits: {maxOutputBytes}}).execute({
      command: "sqlite3", ...createCommandArguments(["-cmd", ".mode tcl", ":memory:", "SELECT x'ff';"]),
      cwd: "/", env: {}, fs: createMemoryFileSystem().fuse!, stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode, maxOutputBytes === 7 ? 0 : 1);
    if (maxOutputBytes === 7) assert.equal(stdout, '"\\377"\n');
    else assert.ok(stderr.includes("maxOutputBytes"), stderr);
  }
});
