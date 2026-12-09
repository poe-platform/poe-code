import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";

for (const command of [".headers", ".bail"]) for (const prior of ["on", "off"]) {
  for (const argument of ["", "on off", "\"on\"off", "'on' off"]) test(`sqlite ${command} rejects ${JSON.stringify(argument)} and retains ${prior}`, async () => {
    const input = `${command} ${prior}\n${command} ${argument}\nSELECT 1 AS a;\n`;
    let stdout = "", stderr = "";
    const result = await createSqlite3Command().execute({
      command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(input), signal: new AbortController().signal,
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode, 1);
    assert.equal(stderr, `Usage: ${command} on|off\n`);
    assert.equal(stdout, prior === "on" ? command === ".bail" ? "" : "a\n1\n" : "1\n");
    assert.equal(evalSyncSqlite3(new TextEncoder().encode(input), [":memory:"]), undefined);
  });
}
