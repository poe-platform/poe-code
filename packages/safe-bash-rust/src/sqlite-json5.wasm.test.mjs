import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/json5-cases.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 accepts SQLite JSON5`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const item of cases) {
      const sql = item.setup + item.query;
      const result = await shell.exec(`sqlite3 :memory: '${sql.replaceAll("'", "'\\''")}'`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], item.name);
    }
    for (const depth of [1000, 1001]) {
      const doc = "[".repeat(depth) + "0" + "]".repeat(depth);
      const sql = `SELECT json_valid('${doc}',2);`;
      const result = await shell.exec(`sqlite3 :memory: '${sql.replaceAll("'", "'\\''")}'`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, depth === 1000 ? "1\n" : "0\n", ""]);
    }
    await shell.exec(`sqlite3 /json5.db "CREATE TABLE t(doc TEXT); INSERT INTO t VALUES('{a:1,}'); UPDATE t SET doc=json_set(doc,'$.b',json('[2,3,]'));"`);
    const saved = await shell.exec(`sqlite3 /json5.db "SELECT json_extract(doc,'$.a'),json_extract(doc,'$.b'),json_valid(doc) FROM t;"`);
    assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, "1|[2,3]|1\n", ""]);
    const jq = await shell.exec("printf '%s' '{a:1}' | jq .");
    assert.notEqual(jq.exitCode, 0);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});
