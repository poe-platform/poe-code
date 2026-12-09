import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import cases from "./boolean-cases.json" with {type: "json"};

// Captured from the SQLite 3.53.0 CLI; warnings do not set the exit status.
for (const c of cases) {
  for (const command of [".headers", ".bail"]) test(`sqlite ${command} boolean ${c.argument}`, async () => {
    const query = command === ".headers" ? "SELECT 1 AS a;\n" : "SELECT * FROM absent;\nSELECT 2;\n";
    const input = `${command} on\n${command} ${c.argument}\n${query}`;
    let stdout = "", stderr = "";
    const result = await createSqlite3Command().execute({
      command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(input), signal: new AbortController().signal,
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode, command === ".headers" ? 0 : 1);
    assert.equal(stdout, command === ".headers" ? c.headers : c.afterError);
    if (command === ".headers") assert.equal(stderr, c.warning);
    else {
      assert.equal(stderr.split("\n").filter(line => line.startsWith("ERROR:")).join("\n"), c.warning.trimEnd());
      assert.ok(stderr.includes("no such table: absent"), stderr);
    }
    // The stdout-only fast path must defer diagnostics to the async command.
    assert.equal(evalSyncSqlite3(new TextEncoder().encode(input), [":memory:"]),
      command === ".bail" || c.warning ? undefined : c.headers);
  });
}

for (const command of [".echo", ".changes"]) for (const argument of ["2", "YeS", "4294967296", "true"]) {
  test(`sqlite ${command} shares boolean conversion for ${argument}`, async () => {
    const enabled = argument === "2" || argument === "YeS";
    const input = `${command} ${argument}\nCREATE TABLE t(x);\nINSERT INTO t VALUES(1);\n`;
    const expected = !enabled ? "" : command === ".echo" ? "CREATE TABLE t(x)\nINSERT INTO t VALUES(1)\n" : "changes: 0   total_changes: 0\nchanges: 1   total_changes: 1\n";
    let stdout = "", stderr = "";
    const result = await createSqlite3Command().execute({
      command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(input), signal: new AbortController().signal,
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode, 0);
    assert.equal(stdout, expected);
    assert.equal(stderr, argument === "true" ? 'ERROR: Not a boolean value: "true". Assuming "no".\n' : "");
    assert.equal(evalSyncSqlite3(new TextEncoder().encode(input), [":memory:"]), argument === "true" ? undefined : expected);
  });
}
