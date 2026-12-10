import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
import {RustWasmBash} from "./index.js";
const cases = JSON.parse(await readFile(new URL("../../safe-bash-command-sqlite3/src/change-counters-cases.json", import.meta.url), "utf8"));

const returningCases = JSON.parse(await readFile(new URL("../tests/fixtures/sqlite-returning.json", import.meta.url), "utf8"));

for (const runtime of ["TypeScript", "Rust"]) for (const item of [...cases, ...returningCases]) test(`${runtime} sqlite3 change counters: ${item.name}`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`sqlite3 ${args}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], item.args.join(" "));
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});

for (const runtime of ["TypeScript", "Rust"]) for (const [operation, statement, trigger] of [
  ["insert", "INSERT INTO t VALUES(3,NULL),(4,'longer')", "AFTER INSERT ON t WHEN new.x=4"],
  ["update", "UPDATE t SET x=x+10", "AFTER UPDATE ON t WHEN old.x=2"],
  ["delete", "DELETE FROM t", "AFTER DELETE ON t WHEN old.x=2"],
]) test(`${runtime} sqlite3 ${operation} RETURNING redirects formatted rows and suppresses aborted output`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    const result = await shell.exec("sqlite3 /test.db", {stdin: `
CREATE TABLE t(x,y);
INSERT INTO t VALUES(1,NULL),(2,'longer');
.mode column
.headers on
.nullvalue MISSING
.output /returned
${statement} RETURNING x,y;
.output stdout
.print done
`});
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "done\n", ""]);
    const rows = operation === "insert" ? [3, 4] : operation === "update" ? [11, 12] : [1, 2];
    const width = operation === "update" ? 2 : 1;
    const output = await shell.exec("cat /returned");
    assert.equal(output.stdout, `x${" ".repeat(width + 1)}y      \n${"-".repeat(width)}  -------\n${String(rows[0]).padEnd(width)}  MISSING\n${String(rows[1]).padEnd(width)}  longer \n`);
    const setup = await shell.exec("sqlite3 /test.db", {stdin: `DELETE FROM t; INSERT INTO t VALUES(1,NULL),(2,'longer'); CREATE TRIGGER stop ${trigger} BEGIN SELECT RAISE(ABORT,'stop'); END;`});
    assert.equal(setup.exitCode, 0, setup.stderr);
    const failed = await shell.exec("sqlite3 /test.db", {stdin: `.mode box\n.headers on\n.nullvalue MISSING\n.output /aborted\n${statement} RETURNING x,y;`});
    assert.equal(failed.exitCode, 1);
    assert.equal(failed.stdout, "");
    assert.match(failed.stderr, /stop/);
    assert.equal((await shell.exec("cat /aborted")).stdout, "");
    assert.equal((await shell.exec('sqlite3 /test.db "SELECT x FROM t ORDER BY x"')).stdout, "1\n2\n");
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
