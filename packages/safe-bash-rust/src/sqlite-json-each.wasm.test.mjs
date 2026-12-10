import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/json-each-cases.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 exposes native json_each metadata`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const item of cases) {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`sqlite3 ${args}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], item.args.at(-1));
    }
    const setup = await shell.exec("sqlite3 data.db", {stdin: `CREATE TABLE t(n INTEGER,payload TEXT);
INSERT INTO t VALUES(7,'[10,20]');
CREATE VIEW items AS SELECT n,j.key,j.value,j.type,j.atom,j.parent,j.fullkey,j.path FROM t,json_each(t.payload) j;
`});
    assert.deepEqual([setup.exitCode, setup.stdout, setup.stderr], [0, "", ""]);
    const reopened = await shell.exec("sqlite3 data.db", {stdin: ".headers on\nSELECT * FROM items;\n"});
    assert.deepEqual([reopened.exitCode, reopened.stdout, reopened.stderr], [0, "n|key|value|type|atom|parent|fullkey|path\n7|0|10|integer|10||$[0]|$\n7|1|20|integer|20||$[1]|$\n", ""]);
    const star = await shell.exec("sqlite3 data.db", {stdin: ".headers on\nSELECT * FROM t,json_each(t.payload) j;\n"});
    assert.equal(star.exitCode, 0, star.stderr);
    const [header, ...rows] = star.stdout.trimEnd().split("\n");
    assert.equal(header, "n|payload|key|value|type|atom|id|parent|fullkey|path");
    const ids = rows.map(row => row.split("|")[6]);
    assert.ok(ids.every(id => Number.isInteger(Number(id))));
    assert.equal(new Set(ids).size, 2);
    assert.deepEqual(rows.map(row => row.split("|").filter((_, index) => index !== 6).join("|")), [
      "7|[10,20]|0|10|integer|10||$[0]|$", "7|[10,20]|1|20|integer|20||$[1]|$",
    ]);
    for (const projection of ["*", "j.*"]) {
      const direct = await shell.exec("sqlite3 -header :memory:", {stdin: `SELECT ${projection} FROM json_each('[10,20]') j;`});
      assert.equal(direct.exitCode, 0, direct.stderr);
      assert.equal(direct.stdout.split("\n")[0], "key|value|type|atom|id|parent|fullkey|path");
    }
    await assert.rejects(shell.exec("sqlite3 -header data.db 'SELECT * FROM items'", {limits: {maxOutputBytes: 16}}), {name: "ShellLimitError", limit: "maxOutputBytes"});
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
