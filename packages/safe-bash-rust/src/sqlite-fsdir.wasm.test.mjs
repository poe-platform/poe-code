import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {RustWasmBash} from "./index.js";

const query = "SELECT name,mode & 61440,typeof(data),hex(data),level FROM fsdir('data') ORDER BY name;";
const expected = "data|16384|null||1\ndata/dangling|40960|text|616273656E74|2\ndata/empty|32768|blob||2\ndata/link|40960|text|726F772E747874|2\ndata/loop|40960|text|2E|2\ndata/row.txt|32768|blob|6162630A|2\ndata/sub|16384|null||2\ndata/sub/bin|32768|blob|00FF80|3\n";
const cases = [
  [query, expected],
  ["SELECT count(*) FROM fsdir('data') WHERE name LIKE '%row.txt';", "1\n"],
  ["SELECT name,level FROM fsdir('row.txt','data');", "row.txt|1\n"],
  ["SELECT name,level FROM fsdir('/row.txt','data');", "/row.txt|1\n"],
  ["SELECT count(*) FROM fsdir('data',NULL);", "8\n"],
  ["SELECT count(*) FROM fsdir(X'64617461');", "8\n"],
  ["SELECT name FROM fsdir(X'726F772E747874',X'64617461');", "row.txt\n"],
  ["WITH p(n) AS (VALUES('data/row.txt'),('data/empty')) SELECT f.name FROM p,fsdir(p.n) AS f ORDER BY f.name;", "data/empty\ndata/row.txt\n"],
];

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} public shell fsdir matches native SQLite`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    const setup = await shell.exec("mkdir -p /work/data/sub; printf 'abc\\n' > /work/data/row.txt; printf '\\000\\377\\200' > /work/data/sub/bin; touch /work/data/empty; ln -s row.txt /work/data/link; ln -s . /work/data/loop; ln -s absent /work/data/dangling");
    assert.equal(setup.exitCode, 0, setup.stderr);
    for (const [sql, stdout] of cases) {
      // The expected bytes were captured from SQLite's fileio extension. A local
      // SQLite shell can also provide a live comparison without writing host files.
      if (process.env.SQLITE3_NATIVE) {
        const native = spawnSync(process.env.SQLITE3_NATIVE, [":memory:", sql], {
          cwd: fileURLToPath(new URL("../../safe-bash-command-sqlite3/src/fixtures/fsdir", import.meta.url)), encoding: "utf8"
        });
        assert.deepEqual([native.status, native.stdout, native.stderr], [0, stdout, ""], sql);
      }
      const result = await shell.exec(`cd /work; sqlite3 :memory: <<'SQL'\n${sql}\nSQL`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""], sql);
    }
    for (const [sql, message] of [
      ["SELECT * FROM fsdir();", "requires an argument"],
      ["SELECT * FROM fsdir(NULL);", "requires a non-NULL argument"],
      ["SELECT * FROM fsdir('missing');", "cannot stat file: missing"],
      ["SELECT * FROM fsdir('data',NULL,1);", "too many arguments on fsdir() - max 2"],
      ["CREATE VIEW forbidden AS SELECT * FROM fsdir('data'); SELECT * FROM forbidden;", 'unsafe use of virtual table "fsdir"'],
      ["CREATE TABLE t(n); CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT * FROM fsdir('data'); END; INSERT INTO t VALUES(1);", 'unsafe use of virtual table "fsdir"'],
    ]) {
      if (process.env.SQLITE3_NATIVE) {
        const native = spawnSync(process.env.SQLITE3_NATIVE, [":memory:", sql], {
          cwd: fileURLToPath(new URL("../../safe-bash-command-sqlite3/src/fixtures/fsdir", import.meta.url)), encoding: "utf8"
        });
        assert.equal(native.status, 1, sql);
        assert.ok(native.stderr.includes(message), native.stderr);
      }
      const result = await shell.exec(`cd /work; sqlite3 :memory: <<'SQL'\n${sql}\nSQL`);
      assert.equal(result.exitCode, 1, sql);
      assert.ok(result.stderr.includes(message), result.stderr);
    }
    const missing = await shell.exec("sqlite3 :memory: \"SELECT * FROM fsdir('/etc/passwd');\"");
    assert.equal(missing.exitCode, 1);
    assert.ok(missing.stderr.includes("cannot stat file: /etc/passwd"), missing.stderr);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
