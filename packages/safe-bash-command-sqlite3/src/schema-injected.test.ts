import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";
import test from "node:test";
import init from "@sqlite.org/sqlite-wasm";
import {createMemoryFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command} from "./index.js";

const wasmBinary = await readFile(createRequire(import.meta.url).resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"));
const sqlite = await init({wasmBinary} as Parameters<typeof init>[0]);

test("sqlite schema reads view metadata from an injected native engine without executing views", async () => {
  const db = new sqlite.oo1.DB();
  let stdout = "", stderr = "";
  try {
    const command = createSqlite3Command({engine: {exec(sql: string) {
      const rows: (string | number | bigint | Uint8Array | null)[][] = [];
      const columns: string[] = [];
      db.exec({sql, rowMode: "array", resultRows: rows, columnNames: columns});
      return [{rows, columns}];
    }}});
    const result = await command.execute({
      command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {},
      fs: createMemoryFileSystem(), signal: new AbortController().signal,
      stdin: toByteSource("CREATE VIEW explicit(a,b) AS SELECT 1; CREATE VIEW overflow AS SELECT abs(-9223372036854775808) AS n;\n.schema\n"),
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.deepEqual([result.exitCode, stdout, stderr], [0,
      "CREATE VIEW explicit(a,b) AS SELECT 1\n/* explicit(a,b) */;\nCREATE VIEW overflow AS SELECT abs(-9223372036854775808) AS n\n/* overflow(n) */;\n", ""]);
  } finally {db.close();}
});
