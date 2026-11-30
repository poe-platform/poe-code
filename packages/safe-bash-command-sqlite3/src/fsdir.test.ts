import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFileSystem} from "@poe-code/safe-fs";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, type Sqlite3Limits} from "./index.js";

async function run(sql: string, limits?: Partial<Sqlite3Limits>) {
  const fs = createMemoryFileSystem();
  await fs.mkdir("/work/data/sub", {recursive: true});
  await fs.writeFile("/work/data/row.txt", new TextEncoder().encode("row\n"));
  await fs.writeFile("/work/data/sub/bin", new Uint8Array([0, 255]));
  await fs.symlink("sub", "/work/data/link");
  await fs.chmod!("/work/data/row.txt", 0o640);
  await fs.utimes!("/work/data/row.txt", 1_000_000, 1_000_000);
  let stdout = "", stderr = "";
  const result = await createSqlite3Command({limits}).execute({
    command: "sqlite3", ...createCommandArguments([":memory:", sql]),
    cwd: "/work", env: {}, fs, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  return {code: result.exitCode, stdout, stderr};
}

test("fsdir traverses virtual files and symlinks with SQLite types and levels", async () => {
  assert.deepEqual(await run("SELECT name,mode & 61440,typeof(mtime),typeof(data),hex(data),level FROM fsdir('data') ORDER BY name;"), {
    code: 0, stderr: "", stdout: "data|16384|integer|null||1\ndata/link|40960|integer|text|737562|2\ndata/row.txt|32768|integer|blob|726F770A|2\ndata/sub|16384|integer|null||2\ndata/sub/bin|32768|integer|blob|00FF|3\n",
  });
});

test("fsdir supports bases and expressions", async () => {
  for (const source of ["fsdir('row.txt','data')", "fsdir('row.' || 'txt','data')"]) {
    assert.deepEqual(await run(`SELECT f.name,hex(f.data),f.level FROM ${source} f;`), {code: 0, stdout: "row.txt|726F770A|1\n", stderr: ""});
  }

});

test("fsdir rejects missing paths and invalid arguments", async () => {
  for (const [args, message] of [["", "requires an argument"], ["NULL", "requires a non-NULL argument"], ["'missing'", "cannot stat file: missing"], ["'data',NULL,1", "too many arguments on fsdir() - max 2"]]) {
    const result = await run(`SELECT * FROM fsdir(${args});`);
    assert.equal(result.code, 1);
    assert.ok(result.stderr.includes(message!), result.stderr);
  }
});

test("fsdir traversal and bytes obey command budgets even for count(*)", async () => {
  for (const limits of [{maxRows: 2}, {maxInputBytes: 70}, {maxOutputBytes: 1}]) {
    const result = await run("SELECT count(*) FROM fsdir('data');", limits);
    assert.equal(result.code, 1, JSON.stringify(result));
    assert.ok(result.stderr.includes("limit exceeded"), result.stderr);
  }
});

// Captured with native SQLite 3.53.4 against the same tree.
import cases from "./fsdir-cases.json" with {type: "json"};
for (const item of cases) test(`fsdir native comparison: ${item.sql}`, async () => {
  const result = await run(item.sql);
  assert.deepEqual([result.code, result.stdout], [item.exitCode, item.stdout]);
  if (item.error) assert.ok(result.stderr.includes(item.error.slice(item.error.indexOf(": ") + 2)), result.stderr);
  else assert.equal(result.stderr, "");
});

test("fsdir returns actual virtual permissions and timestamps", async () => {
  assert.deepEqual(await run("SELECT mode,mtime FROM fsdir('data/row.txt');"), {code: 0, stdout: "33184|1000\n", stderr: ""});
});
test("fsdir cannot read a host-only path", async () => {
  const result = await run("SELECT data FROM fsdir('/etc/passwd');");
  assert.equal(result.code, 1);
  assert.ok(result.stderr.includes("cannot stat file"));
});
