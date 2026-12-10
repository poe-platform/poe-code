import { mkdirFusePath, readFuseFile, setattrFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, type Sqlite3Limits} from "./index.js";

async function run(sql: string, limits: Partial<Sqlite3Limits> = {}) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/data/sub", {recursive: true});
  await writeFuseFile(fs, "/work/data/row.txt", new TextEncoder().encode("abc\n"));
  await setattrFusePath(fs, "/work/data/row.txt", { mode: 0o640 });
  await setattrFusePath(fs, "/work/data/row.txt", {atimeNs: 1_700_000_123_456_000_000n, mtimeNs: 1_700_000_123_456_000_000n});
  await writeFuseFile(fs, "/work/data/sub/bin", new Uint8Array([0,255,128]));
  await writeFuseFile(fs, "/work/data/empty", new Uint8Array());
  await symlinkFusePath(fs, "row.txt", "/work/data/link");
  await symlinkFusePath(fs, ".", "/work/data/loop");
  await symlinkFusePath(fs, "absent", "/work/data/dangling");
  let stdout = "", stderr = "";
  const result = await createSqlite3Command({limits}).execute({
    command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/work", env: {}, fs: fs,
    stdin: toByteSource(sql), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  return {code: result.exitCode, stdout, stderr};
}

const listing = "data|16384|null||1\ndata/dangling|40960|text|616273656E74|2\ndata/empty|32768|blob||2\ndata/link|40960|text|726F772E747874|2\ndata/loop|40960|text|2E|2\ndata/row.txt|32768|blob|6162630A|2\ndata/sub|16384|null||2\ndata/sub/bin|32768|blob|00FF80|3\n";
test("fsdir traverses the command filesystem without following links", async () => {
  assert.deepEqual(await run("SELECT name,mode & 61440,typeof(data),hex(data),level FROM fsdir('data') ORDER BY name;"), {code: 0, stdout: listing, stderr: ""});
});
for (const [sql, stdout] of [
  ["SELECT count(*) FROM fsdir('data') WHERE name LIKE '%row.txt';", "1\n"],
  ["SELECT name,level FROM fsdir('row.txt','data');", "row.txt|1\n"],
  ["SELECT name,level FROM fsdir('/row.txt','data');", "/row.txt|1\n"],
  ["SELECT count(*) FROM fsdir('data',NULL);", "8\n"],
  ["SELECT count(*) FROM fsdir(X'64617461');", "8\n"],
  ["SELECT name FROM fsdir(X'726F772E747874',X'64617461');", "row.txt\n"],
  ["SELECT mode,mtime FROM fsdir('data/row.txt');", "33184|1700000123\n"],
  [".open :memory:\nSELECT count(*) FROM fsdir('data');", "8\n"],
  ["SELECT name,level FROM fsdir('/work/data/row.txt');", "/work/data/row.txt|1\n"],
  ["WITH p(n) AS (VALUES('data/row.txt'),('data/empty')) SELECT f.name FROM p,fsdir(p.n) AS f ORDER BY f.name;", "data/empty\ndata/row.txt\n"],
  ["SELECT name FROM fsdir('data') WHERE level <= 1;", "data\n"],
]) test(`fsdir native semantics: ${sql}`, async () => {
  assert.deepEqual(await run(sql!), {code: 0, stdout, stderr: ""});
});
for (const [sql, error] of [
  ["SELECT * FROM fsdir();", "requires an argument"],
  ["SELECT * FROM fsdir(NULL);", "requires a non-NULL argument"],
  ["SELECT * FROM fsdir('missing');", "cannot stat file: missing"],
  ["SELECT * FROM fsdir('');", "cannot stat file:"],
  ["SELECT * FROM fsdir('data',NULL,1);", "too many arguments on fsdir() - max 2"],
]) test(`fsdir rejects invalid input: ${sql}`, async () => {
  const result = await run(sql!);
  assert.equal(result.code, 1);
  assert.ok(result.stderr.includes(error!), result.stderr);
});
for (const limits of [{maxRows: 3}, {maxInputBytes: 130}, {maxOutputBytes: 2}]) test(`fsdir accounts limits: ${JSON.stringify(limits)}`, async () => {
  const result = await run("SELECT name,hex(data) FROM fsdir('data');", limits);
  assert.equal(result.code, 1);
  assert.ok(result.stderr.includes(Object.keys(limits)[0]!), result.stderr);
});
for (const sql of [
  "CREATE VIEW v AS SELECT name FROM fsdir('data'); SELECT * FROM v;",
  "CREATE TABLE t(n); CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT * FROM fsdir('data'); END; INSERT INTO t VALUES(1);",
  "CREATE TABLE t(n); CREATE TRIGGER tr AFTER INSERT ON t WHEN EXISTS(SELECT * FROM fsdir('data')) BEGIN SELECT 1; END; INSERT INTO t VALUES(1);"
]) test(`fsdir rejects stored SQL: ${sql}`, async () => {
  const result = await run(sql);
  assert.equal(result.code, 1);
  assert.ok(result.stderr.includes('unsafe use of virtual table "fsdir"'), result.stderr);
});

test("fsdir filesystem errors leave mutation targets unchanged", async () => {
  const result = await run("CREATE TABLE t(n); INSERT INTO t VALUES('kept'); INSERT INTO t SELECT name FROM fsdir('missing');\nSELECT n FROM t;");
  assert.equal(result.code, 1);
  assert.equal(result.stdout, "kept\n");
  assert.ok(result.stderr.includes("cannot stat file: missing"));
});

test("fsdir rejects non-UTF-8 entries without reading a replacement filename", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/�", new TextEncoder().encode("keep"));
  const native = memory;
  let reads = 0, stdout = "", stderr = "";
  const fs = new Proxy(native, {get(target, key) {
    if (key === "readdir") return async (...args: Parameters<typeof native.readdir>) => {
      const page = await native.readdir(...args);
      return {entries: [...page.entries, {name: Uint8Array.of(0xff), type: "file" as const, nextOffset: (page.entries.at(-1)?.nextOffset ?? 0n) + 1n}], eof: true};
    };
    if (key === "read") return async (...args: Parameters<typeof native.read>) => { reads++; return native.read(...args); };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {}, fs,
    stdin: toByteSource("SELECT name FROM fsdir('/');"), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  assert.equal(result.exitCode, 1);
  assert.match(stderr, /ENOTSUP.*UTF-8/);
  assert.equal(stdout, "");
  assert.equal(reads, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(memory, "/�")), "keep");
});

test("fsdir preserves a leading UTF-8 BOM in a directory entry name", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/\ufeffentry", new TextEncoder().encode("original"));
  await writeFuseFile(memory, "/entry", new TextEncoder().encode("different"));
  let stdout = "", stderr = "";
  const result = await createSqlite3Command().execute({
    command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {}, fs: memory,
    stdin: toByteSource("SELECT hex(name),hex(data) FROM fsdir('/') WHERE typeof(data)='blob' ORDER BY name;"), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout, "2F2F656E747279|646966666572656E74\n2F2FEFBBBF656E747279|6F726967696E616C\n");
});
