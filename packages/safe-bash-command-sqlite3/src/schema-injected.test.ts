import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";
import test from "node:test";
import init from "@sqlite.org/sqlite-wasm";
import {createMemoryFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command} from "./index.js";
import cases from "./schema-cases.json" with {type: "json"};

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
      fs: createMemoryFileSystem().fuse!, signal: new AbortController().signal,
      stdin: toByteSource("CREATE VIEW explicit(a,b) AS SELECT 1; CREATE VIEW overflow AS SELECT abs(-9223372036854775808) AS n; CREATE TEMP VIEW local AS SELECT 2 AS n;\n.schema\n"),
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.deepEqual([result.exitCode, stdout, stderr], [0,
      "CREATE VIEW explicit(a,b) AS SELECT 1\n/* explicit(a,b) */;\nCREATE VIEW overflow AS SELECT abs(-9223372036854775808) AS n\n/* overflow(n) */;\nCREATE VIEW temp.local AS SELECT 2 AS n\n/* temp.local(n) */;\n", ""]);
  } finally {db.close();}
});

test("injected SQLite schema preserves temp objects and replays their ownership", async () => {
  const source = new sqlite.oo1.DB();
  const restored = new sqlite.oo1.DB();
  try {
    source.exec('CREATE TEMP TABLE "scratch space"(v); CREATE UNIQUE INDEX "i x" ON "scratch space"(v); CREATE TABLE permanent(v); CREATE TEMP TRIGGER tr AFTER INSERT ON permanent BEGIN SELECT 1; END;');
    let stdout = "", stderr = "";
    const result = await createSqlite3Command({
      engine: {exec(sql: string) {
        const rows: (string | number | bigint | Uint8Array | null)[][] = [];
        const columns: string[] = [];
        source.exec({sql, rowMode: "array", resultRows: rows, columnNames: columns});
        return [{rows, columns}];
      }},
    }).execute({
      command: "sqlite3", ...createCommandArguments([":memory:"]),
      fs: createMemoryFileSystem().fuse!, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: toByteSource(".schema\n"),
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    restored.exec(stdout);
    assert.deepEqual(restored.selectArrays("SELECT type,name FROM sqlite_master"), [["table", "permanent"]]);
    assert.deepEqual(restored.selectArrays("SELECT type,name FROM sqlite_temp_master ORDER BY type"), [["index", "i x"], ["table", "scratch space"], ["trigger", "tr"]]);
  } finally {
    source.close();
    restored.close();
  }
});

test("injected SQLite lists qualified temporary tables using bare-name patterns", async () => {
  const db = new sqlite.oo1.DB();
  try {
    let stdout = "", stderr = "";
    const result = await createSqlite3Command({engine: {exec(sql: string) {
      const rows: (string | number | bigint | Uint8Array | null)[][] = [];
      const columns: string[] = [];
      db.exec({sql, rowMode: "array", resultRows: rows, columnNames: columns});
      return [{rows, columns}];
    }}}).execute({
      command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {},
      fs: createMemoryFileSystem().fuse!, stdin: toByteSource("CREATE TABLE scratch(v); CREATE TEMP TABLE scratch(v);\n.tables scr%\n"),
      signal: new AbortController().signal,
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.deepEqual([result.exitCode, stdout, stderr], [0, "scratch       temp.scratch\n", ""]);
  } finally {db.close();}
});

for (const c of cases.filter(c => c.name.startsWith("temporary view annotation"))) test(`injected SQLite schema: ${c.name}`, async () => {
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
      fs: createMemoryFileSystem().fuse!, signal: new AbortController().signal,
      stdin: toByteSource(c.input),
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.deepEqual([result.exitCode, stdout, stderr], [0, c.stdout, ""]);
  } finally {db.close();}
});
