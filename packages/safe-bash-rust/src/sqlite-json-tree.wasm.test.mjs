import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/json-tree-cases.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 exposes json_tree traversal metadata`, async () => {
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
    const setup = await shell.exec("sqlite3 data.db", {stdin: `CREATE TABLE t(payload);
INSERT INTO t VALUES('[1,{"x":[true,null,"01"]}]');
CREATE VIEW nodes AS SELECT j.* FROM t,json_tree(t.payload) j;
`});
    assert.deepEqual([setup.exitCode, setup.stdout, setup.stderr], [0, "", ""]);
    const reopened = await shell.exec("sqlite3 -json data.db 'SELECT * FROM nodes;'");
    assert.equal(reopened.exitCode, 0, reopened.stderr);
    const rows = JSON.parse(reopened.stdout);
    const ids = new Map(rows.map(row => [row.id, row.fullkey]));
    assert.equal(ids.size, rows.length);
    assert.ok(rows.every(row => Number.isInteger(row.id)));
    assert.ok(rows.every(row => row.parent === null || ids.has(row.parent)));
    assert.deepEqual(Object.keys(rows[0]), ["key", "value", "type", "atom", "id", "parent", "fullkey", "path"]);
    assert.deepEqual(rows.map(({key, type, atom, parent, fullkey, path}) => [key, type, atom, parent === null ? null : ids.get(parent), fullkey, path]), [
      [null, "array", null, null, "$", "$"],
      [0, "integer", 1, "$", "$[0]", "$"],
      [1, "object", null, "$", "$[1]", "$"],
      ["x", "array", null, "$[1]", "$[1].x", "$[1]"],
      [0, "true", 1, "$[1].x", "$[1].x[0]", "$[1].x"],
      [1, "null", null, "$[1].x", "$[1].x[1]", "$[1].x"],
      [2, "text", "01", "$[1].x", "$[1].x[2]", "$[1].x"],
    ]);
    await assert.rejects(shell.exec("sqlite3 data.db 'SELECT * FROM nodes;'", {limits: {maxOutputBytes: 16}}), {name: "ShellLimitError", limit: "maxOutputBytes"});
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
