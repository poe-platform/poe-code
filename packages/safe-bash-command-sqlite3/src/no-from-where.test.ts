import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command} from "./index.js";
import cases from "./no-from-where-cases.json" with {type: "json"};

for (const c of cases) {
  test(`SELECT without FROM: ${c.sql}`, async () => {
    let stdout = "", stderr = "";
    const result = await createSqlite3Command().execute({
      command: "sqlite3", ...createCommandArguments([":memory:"]),
      cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      stdin: toByteSource(c.sql), signal: new AbortController().signal,
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode, c.error ? 1 : 0, stderr);
    assert.equal(stdout, c.stdout);
    if (c.error) assert.ok(stderr.includes(c.error), stderr);
    else assert.equal(stderr, "");
  });
}
