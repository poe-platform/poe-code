import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";
import init from "@sqlite.org/sqlite-wasm";
import {createMemoryFuseFileSystem, type FuseFileSystem} from "@poe-code/safe-fs";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";
import {SqliteDatabase} from "./engine.js";
import cases from "./integer-literal-cases.json" with {type: "json"};

// Native SQLite reference; the quote-mode REAL format matches SQLite 3.51.0.
for (const item of cases) test(`sqlite3 integer literals: ${item.args.at(-1)}`, async () => {
  assert.deepEqual(await run(createMemoryFuseFileSystem(), item.args, item.input),
    [item.exitCode, item.stdout, item.stderr]);
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.input), item.args), item.stdout);
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(item.args.at(-1)!), item.args.slice(0, -1)), item.stdout);
});

for (const literal of ["0x10000000000000000", "0x00010000000000000000", "-0x8000000000000000", "-(0x8000000000000000)", "-+0x8000000000000000"]) {
  test(`sqlite3 rejects overflowing hexadecimal literal ${literal}`, () => {
    assert.throws(() => new SqliteDatabase().exec(`SELECT ${literal}`),
      (error: Error) => error.message.startsWith("hex literal too big:"));
  });
}

const setup = "CREATE TABLE numbers(n); INSERT INTO numbers VALUES(9223372036854775807),(9223372036854775808),(-9223372036854775808),(-9223372036854775809),(0xffffffffffffffff);";
const query = "SELECT typeof(n),json_array(n) FROM numbers ORDER BY rowid;";
const expected = "integer|[9223372036854775807]\nreal|[9.22337203685478e+18]\ninteger|[-9223372036854775808]\nreal|[-9.22337203685478e+18]\ninteger|[-1]\n";

test("sqlite3 preserves integer literal storage types across command invocations", async () => {
  const fs = createMemoryFuseFileSystem();
  assert.deepEqual(await run(fs, ["/numbers.db", setup]), [0, "", ""]);
  assert.deepEqual(await run(fs, ["/numbers.db", query]), [0, expected, ""]);
});

test("integer literal database bytes round-trip through native SQLite", async () => {
  const wasmBinary = await readFile(createRequire(import.meta.url).resolve("@sqlite.org/sqlite-wasm/sqlite3.wasm"));
  const sqlite = await init({wasmBinary} as Parameters<typeof init>[0]);
  const native = new sqlite.oo1.DB();
  const safe = new SqliteDatabase();
  try {
    safe.exec(setup);
    const bytes = safe.serializeToBytes();
    const pointer = sqlite.wasm.allocFromTypedArray(bytes);
    assert.equal(sqlite.capi.sqlite3_deserialize(native, "main", pointer, bytes.length, bytes.length,
      sqlite.capi.SQLITE_DESERIALIZE_FREEONCLOSE), 0);
    const rows = expected.trimEnd().split("\n").map(line => line.split("|"));
    assert.deepEqual(native.selectArrays(query), rows);
    assert.deepEqual(native.selectArrays("PRAGMA integrity_check"), [["ok"]]);
    native.exec("INSERT INTO numbers VALUES(9223372036854775808)");
    safe.loadFromBytes(sqlite.capi.sqlite3_js_db_export(native));
    assert.deepEqual(safe.exec(query)[0]!.rows, [...rows, ["real", "[9.22337203685478e+18]"]]);
  } finally {native.close();}
});

async function run(fs: FuseFileSystem, args: string[], input = "") {
  let stdout = "", stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments(args),
    cwd: "/", env: {}, fs: fs, stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  return [result.exitCode, stdout, stderr];
}
