import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";

for (const [setup, expected] of [
  ["", "1|2\n"],
  [".mode csv\n.headers on\n", "a,b\r\n1,2\r\n"],
  [".separator :\n", "1:2\n"],
  [".mode quote\n", "1,2\n"],
] as const) for (const bail of [false, true]) test(`sqlite invalid mode retains output settings: ${JSON.stringify(setup)}, bail=${bail}`, async () => {
  const input = `${setup}${bail ? ".bail on\n" : ""}.mode nonsense\nSELECT 1 AS a, 2 AS b;\n`;
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(input), [":memory:"]), undefined);
  let stdout = "", stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.equal(result.exitCode, 1);
  assert.equal(stdout, bail ? "" : expected);
  assert.equal(stderr, "Error: mode should be one of: ascii box column csv html insert json line list markdown quote table tabs tcl\n");
});
