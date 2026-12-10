import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command} from "./index.js";

for (const [flags, setup, ending] of [
  [[], ".mode csv\n", "\r\n"], [["-csv"], "", "\n"], [["-csv"], ".mode csv\n", "\r\n"],
] as const) for (const output of ["", ".once /result.csv\n", ".output /result.csv\n"]) {
  for (const sql of [
    "SELECT 'a'||char(10)||'b'||char(13)||char(10)||'\"c' AS value;",
    "CREATE TABLE t(x); INSERT INTO t VALUES('a'||char(10)||'b'||char(13)||char(10)||'\"c') RETURNING x;",
  ]) test(`sqlite CSV endings: ${flags} ${JSON.stringify(setup)} ${JSON.stringify(output)} ${sql}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = `${setup}${output}${sql}\n.output stdout\n.print done\n`;
    let stdout = "", stderr = "";
    const result = await createSqlite3Command().execute({
      command: "sqlite3", ...createCommandArguments([...flags, ":memory:"]), cwd: "/", env: {}, fs: fs,
      stdin: toByteSource(input), signal: new AbortController().signal,
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const csv = `"a\nb\r\n""c"${ending}`;
    assert.equal(stdout, output ? "done\n" : `${csv}done\n`);
    if (output) assert.deepEqual(await readFuseFile(fs, "/result.csv"), new TextEncoder().encode(csv));
  });
}
