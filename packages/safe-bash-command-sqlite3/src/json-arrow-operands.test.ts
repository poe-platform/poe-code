import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";
import test from "node:test";
import init from "@sqlite.org/sqlite-wasm";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import cases from "./json-arrow-operands-cases.json" with {type: "json"};

const sqlite = await init({wasmBinary: await readFile(createRequire(import.meta.url).resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"))} as Parameters<typeof init>[0]);

for (const c of cases) {
  test(`native SQLite JSON arrow operands: ${c.name}`, () => {
    const db = new sqlite.oo1.DB();
    try {
      db.exec(c.setup);
      assert.equal(db.selectArrays(c.query).map(row => row.join("|") + "\n").join(""), c.stdout);
    } finally { db.close(); }
  });

  test(`sqlite3 JSON arrow operands async, sync and reopened: ${c.name}`, async () => {
    assert.equal(evalSyncSqlite3(undefined, [":memory:", c.setup + c.query]), c.stdout);
    const fs = createMemoryFuseFileSystem();
    for (const [sql, expected] of [[c.setup + c.query, c.stdout], [c.query, c.stdout]]) {
      let stdout = "", stderr = "";
      const result = await createSqlite3Command().execute({
        command: "sqlite3", ...createCommandArguments(["/db"]), cwd: "/", env: {}, fs: fs,
        stdin: toByteSource(sql!), signal: new AbortController().signal,
        stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
      });
      assert.deepEqual([result.exitCode, stdout, stderr], [0, expected, ""]);
    }
  });
}
