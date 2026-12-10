import { mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, type Sqlite3CommandsOptions} from "./index.js";
import {SqliteDatabase} from "./engine.js";

async function run(fs: ReturnType<typeof createMemoryFuseFileSystem>, input: string, path = "/first.db", options?: Sqlite3CommandsOptions) {
  let stdout = "", stderr = "";
  const result = await createSqlite3Command(options).execute({
    command: "sqlite3", ...createCommandArguments([path]), cwd: "/", env: {}, fs: fs,
    stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  return {code: result.exitCode, stdout, stderr};
}

for (const begin of ["BEGIN", "SAVEPOINT s"]) test(`sqlite .open rolls back ${begin} and preserves both files`, async () => {
  const fs = createMemoryFuseFileSystem();
  const result = await run(fs, `CREATE TABLE t(v); INSERT INTO t VALUES(1); ${begin}; INSERT INTO t VALUES(2);\n.open second.db\nCREATE TABLE u(v); INSERT INTO u VALUES(3);\n.open first.db\nSELECT v FROM t;\n`);
  assert.deepEqual(result, {code: 0, stdout: "1\n", stderr: ""});
  assert.deepEqual(await run(fs, "SELECT v FROM t;", "/first.db"), {code: 0, stdout: "1\n", stderr: ""});
  assert.deepEqual(await run(fs, "SELECT v FROM u;", "/second.db"), {code: 0, stdout: "3\n", stderr: ""});
});

test("sqlite .open resets connection state and preserves output settings", async () => {
  const fs = createMemoryFuseFileSystem();
  const result = await run(fs, "CREATE TABLE old(n); PRAGMA user_version=7; PRAGMA foreign_keys=ON;\n.parameter set @x 9\n.headers on\n.open :memory:\n.tables\nPRAGMA user_version;\n.parameter list\nSELECT last_insert_rowid();\n");
  assert.deepEqual(result, {code: 0, stdout: "user_version\n0\nlast_insert_rowid()\n0\n", stderr: ""});
  assert.equal((await run(fs, ".tables\n")).stdout, "old\n");
});

test("sqlite .open saves before enabling readonly and resets it on the next open", async () => {
  const fs = createMemoryFuseFileSystem();
  const result = await run(fs, "CREATE TABLE t(v); INSERT INTO t VALUES(1);\n.open --readonly first.db\nINSERT INTO t VALUES(2);\n.open second.db\nCREATE TABLE u(v); INSERT INTO u VALUES(3); SELECT v FROM u;\n");
  assert.equal(result.code, 1);
  assert.equal(result.stdout, "3\n");
  assert.equal(result.stderr, "Error: attempt to write a readonly database\n");
  assert.equal((await run(fs, "SELECT v FROM t;", "/first.db")).stdout, "1\n");
  assert.equal((await run(fs, "SELECT v FROM u;", "/second.db")).stdout, "3\n");
});

for (const flag of ["--new", "-new"]) test(`sqlite .open ${flag} replaces an existing database even without further writes`, async () => {
  const fs = createMemoryFuseFileSystem();
  const result = await run(fs, `CREATE TABLE old(n);\n.open ${flag} first.db\n.tables\n`);
  assert.deepEqual(result, {code: 0, stdout: "", stderr: ""});
  assert.equal((await run(fs, ".tables\n")).stdout, "");
});

for (const command of [".open --nonsense second.db", ".open ---new first.db", ".open second.db ignored.db"]) test(`sqlite rejects invalid open arguments before closing: ${command}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const result = await run(fs, `CREATE TABLE old(n);\n${command}\n.tables\n`);
  assert.equal(result.code, 1);
  assert.equal(result.stdout, "old\n");
  assert.ok(result.stderr.includes(command.includes("ignored") ? 'extra argument: "ignored.db"' : `unknown option: ${command.split(" ")[1]}`));
  assert.equal((await run(fs, ".tables\n")).stdout, "old\n");
});

for (const target of ["--readonly missing.db", "missing/new.db"]) test(`sqlite .open ${target} falls back to a fresh memory database`, async () => {
  const fs = createMemoryFuseFileSystem();
  const result = await run(fs, `CREATE TABLE old(n);\n.open ${target}\n.tables\nCREATE TABLE after(n);\n.tables\n`);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, "after\n");
  assert.ok(result.stderr.includes("Notice: using substitute in-memory database"), result.stderr);
  assert.equal((await run(fs, ".tables\n")).stdout, "old\n");
});

test("sqlite .open creates a fresh injected engine through its factory", async () => {
  const fs = createMemoryFuseFileSystem(), paths: string[] = [];
  const result = await run(fs, "CREATE TABLE old(n);\n.open :memory:\n.tables\n", ":memory:", {
    engine: ({dbPath}) => {paths.push(dbPath); return new SqliteDatabase();},
  });
  assert.deepEqual(result, {code: 0, stdout: "", stderr: ""});
  assert.deepEqual(paths, [":memory:", ":memory:"]);
});

for (const command of [".open", '.open ""']) test(`sqlite ${command} uses a temporary database and an empty display name`, async () => {
  const result = await run(createMemoryFuseFileSystem(), `CREATE TABLE old(n);\n${command}\n.show\n.tables\n`);
  assert.equal(result.code, 0, result.stderr);
  assert.ok(result.stdout.endsWith("    filename: \n"), result.stdout);
});

test("sqlite .open preserves a fixed injected engine when it cannot create a connection", async () => {
  const engine = new SqliteDatabase();
  const result = await run(createMemoryFuseFileSystem(), "CREATE TABLE old(n);\n.open :memory:\n.tables\n", ":memory:", {engine});
  assert.equal(result.code, 1);
  assert.equal(result.stdout, "old\n");
  assert.match(result.stderr, /requires an engine factory/);
});

for (const query of ["", "CREATE TABLE overwritten(n);\n.tables\n"]) test(`sqlite .open retains corrupt files and allows recovery: ${Boolean(query)}`, async () => {
  const bytes = new TextEncoder().encode("not a database\n".repeat(100));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/bad.db", bytes);
  const result = await run(fs, `CREATE TABLE old(n);\n.open bad.db\n${query}.open :memory:\nSELECT 2;\n`);
  assert.equal(result.code, query ? 1 : 0, result.stderr);
  assert.equal(result.stdout, "2\n");
  assert.deepEqual(await readFuseFile(fs, "/bad.db"), bytes);
  assert.equal((await run(fs, ".tables\n")).stdout, "old\n");
});

test("sqlite .open --new cannot remove a directory", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/directory");
  const result = await run(fs, ".open --new directory\nCREATE TABLE after(n);\n.tables\n");
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, "after\n");
  assert.match(result.stderr, /using substitute in-memory database/);
  assert.equal((await statFusePath(fs, "/directory")).type, "directory");
});
