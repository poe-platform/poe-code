import assert from "node:assert/strict";
import { Shell, agentCommands, createAgentCommands } from "@poe-platform/safe-bash";
import { pythonCommands } from "@poe-platform/safe-bash/commands/python";
import { createNodeCommand } from "@poe-platform/safe-bash/commands/node";
import { createMemoryFuseFileSystem, createMountFuseFileSystem, readFuseFile } from "@poe-platform/safe-fs/core";
import { sqlite3Commands, evalSyncSqlite3 } from "@poe-platform/safe-bash-command-sqlite3";

const memory = createMemoryFuseFileSystem();
const fs = createMountFuseFileSystem([
  { path: "/", core: memory, readOnly: false },
  { path: "/ro", core: memory, readOnly: true }
]);
let shell = new Shell({ fs }).use(agentCommands()).use(pythonCommands()).register(createNodeCommand()).use(sqlite3Commands());
try {
  const descendingSetup = "CREATE TABLE t(id INTEGER PRIMARY KEY DESC,value TEXT); INSERT INTO t VALUES(7,'a'),(NULL,'b'); INSERT INTO t(value) VALUES('c'); UPDATE t SET rowid=9 WHERE id=7;";
  const descendingQuery = "SELECT rowid AS internal_id,id AS app_id,value FROM t ORDER BY rowid;";
  const descendingOutput = '[{"internal_id":2,"app_id":null,"value":"b"},\n{"internal_id":3,"app_id":null,"value":"c"},\n{"internal_id":9,"app_id":7,"value":"a"}]\n';
  assert.equal(evalSyncSqlite3(new Uint8Array(), ["-json", ":memory:", descendingSetup + descendingQuery]), descendingOutput);
  for (const [script, expected] of [
    [`sqlite3 -json :memory: "${descendingSetup + descendingQuery}"`, descendingOutput],
    [`sqlite3 /descending.db "${descendingSetup}"`, ""],
    [`sqlite3 -json /descending.db "${descendingQuery}"`, descendingOutput]
  ]) {
    const result = await shell.exec(script);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
  }
  const descendingBytes = await readFuseFile(fs, "/descending.db");
  assert.equal(evalSyncSqlite3(new Uint8Array(), ["-json", "/descending.db", descendingQuery], () => descendingBytes), descendingOutput);
  const orphanSetup = await shell.exec(`sqlite3 /orphans.db 'PRAGMA foreign_keys=OFF;
CREATE TABLE parent(id TEXT COLLATE NOCASE PRIMARY KEY);
CREATE TABLE child(id INTEGER PRIMARY KEY,pid REFERENCES parent);
INSERT INTO parent VALUES("valid"); INSERT INTO child VALUES(4,"VALID"),(9,"missing"),(12,NULL);'`);
  assert.deepEqual([orphanSetup.exitCode, orphanSetup.stdout, orphanSetup.stderr], [0, "", ""]);
  const violation = '[{"table":"child","rowid":9,"parent":"parent","fkid":0}]\n';
  for (const script of [
    "sqlite3 -json /orphans.db 'PRAGMA foreign_key_check;'",
    "sqlite3 -json /orphans.db <<'SQL'\nPRAGMA foreign_key_check(child);\nSQL"
  ]) {
    const checked = await shell.exec(script);
    assert.deepEqual([checked.exitCode, checked.stdout, checked.stderr], [0, violation, ""]);
  }
  for (const [operation, sql] of [["ATTACH", "ATTACH ':memory:' AS extra;"], ["DETACH", "DETACH missing;"]]) {
    const rejected = await shell.exec(`sqlite3 :memory: "${sql} SELECT 'should not run';"`);
    assert.deepEqual([rejected.exitCode, rejected.stdout, rejected.stderr],
      [1, "", `Error: ${operation} is unsupported by the built-in SQLite engine\n`]);
    const preserved = await shell.exec(`sqlite3 :memory: <<'SQL'
CREATE TABLE kept(v); INSERT INTO kept VALUES('main');
CREATE TEMP TABLE scratch(v); INSERT INTO scratch VALUES('temp');
${sql}
SELECT v FROM main.kept; SELECT v FROM temp.scratch; PRAGMA database_list;
SQL`);
    assert.deepEqual([preserved.exitCode, preserved.stdout, preserved.stderr],
      [1, "main\ntemp\n0|main|\n1|temp|\n", `Error: ${operation} is unsupported by the built-in SQLite engine\n`]);
  }
  const strict = await shell.exec(`sqlite3 :memory: "CREATE TABLE t(n INTEGER) STRICT; INSERT INTO t VALUES('wrong'); SELECT n FROM t;"`);
  assert.equal(strict.exitCode, 19);
  assert.equal(strict.stdout, "");
  assert.equal(strict.stderr, "Error: stepping, cannot store TEXT value in INTEGER column t.n (19)\n");
  for (const [script, stdout] of [
    ['sqlite3 /data.db "CREATE TABLE items(id INTEGER PRIMARY KEY, name TEXT); INSERT INTO items VALUES(1,\'first\');"', ""],
    ['sqlite3 /data.db "INSERT INTO items VALUES(2,\'second\'); SELECT name FROM items ORDER BY id;"', "first\nsecond\n"],
    ["head -c 15 /data.db", "SQLite format 3"],
    ['node -e \'const fs = require("fs"); console.log(fs.readFileSync("/data.db", "utf8").slice(0,15)); fs.writeFileSync("/node.db", fs.readFileSync("/data.db"));\'', "SQLite format 3\n"],
    ['python3 -c \'data = open("/node.db", "rb").read(); print(data[:15].decode()); open("/python.db", "wb").write(data)\'', "SQLite format 3\n"],
    ['sqlite3 /python.db "SELECT count(*) FROM items;"', "2\n"]
  ]) {
    const result = await shell.exec(script);
    assert.equal(result.exitCode, 0, `${script}: ${result.stderr}`);
    assert.equal(result.stdout, stdout, script);
  }
  const bytes = await readFuseFile(fs, "/data.db");
  assert.equal(new TextDecoder().decode(bytes.subarray(0, 16)), "SQLite format 3\0");
  await shell.dispose();
  shell = new Shell({ fs }).use(sqlite3Commands());
  const reopened = await shell.exec('sqlite3 /data.db "SELECT name FROM items ORDER BY id;"');
  assert.equal(reopened.exitCode, 0, reopened.stderr);
  assert.equal(reopened.stdout, "first\nsecond\n");
  const readable = await shell.exec('sqlite3 /ro/data.db "SELECT count(*) FROM items;"');
  assert.equal(readable.exitCode, 0, readable.stderr);
  assert.equal(readable.stdout, "2\n");
  const readonly = await shell.exec('sqlite3 /ro/data.db "INSERT INTO items VALUES(3,\'denied\');"');
  assert.notEqual(readonly.exitCode, 0);
  assert.ok(readonly.stderr.includes("EROFS") || readonly.stderr.includes("read-only"), readonly.stderr);
  assert.deepEqual(await readFuseFile(fs, "/data.db"), bytes);
  const controller = new AbortController(), reason = new Error("cancel SQLite query");
  const pending = shell.exec('sqlite3 :memory: "WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n) SELECT sum(x) FROM n;"', { signal: controller.signal });
  const timer = setTimeout(() => controller.abort(reason), 20);
  try { await assert.rejects(pending, error => error === reason); }
  finally { clearTimeout(timer); }
  const recovered = await shell.exec('sqlite3 /data.db "SELECT count(*) FROM items;"');
  assert.equal(recovered.exitCode, 0, recovered.stderr);
  assert.equal(recovered.stdout, "2\n");
  await assert.rejects(import("@poe-platform/safe-bash/commands/sqlite3"), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" });
  assert.equal(createAgentCommands().some(command => command.name === "sqlite3"), false);
} finally {
  await shell.dispose();
  await fs.destroy();
}
console.log("Standalone SQLite: shared Shell/Node/Python FUSE files, persistence, read-only mounts, cancellation and recovery passed");
