import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/json5-cases.json" with {type: "json"};

// Expected results captured from SQLite 3.53.4.
for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 accepts SQLite JSON5`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const {Shell, agentCommands, createMemoryFileSystem} = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFileSystem()}).use(agentCommands());
  }
  try {
    for (const item of cases) {
      const result = await shell.exec("sqlite3 :memory:", {stdin: item.sql});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, item.stdout, ""], item.sql);
    }
    const setup = await shell.exec("sqlite3 data.db", {stdin: "CREATE TABLE t(doc); INSERT INTO t VALUES('{a:[1,2,],}');"});
    assert.equal(setup.exitCode, 0, setup.stderr);
    const update = await shell.exec("sqlite3 data.db", {stdin: "UPDATE t SET doc=json_set(doc,'$.b',3);"});
    assert.equal(update.exitCode, 0, update.stderr);
    const read = await shell.exec("sqlite3 data.db", {stdin: "SELECT doc,json_extract(doc,'$.a[1]'),json_valid(doc) FROM t;"});
    assert.deepEqual([read.exitCode, read.stdout, read.stderr], [0, '{"a":[1,2],"b":3}|2|1\n', ""]);
    for (const depth of [1000, 1001]) {
      const doc = "[".repeat(depth) + "0" + "]".repeat(depth);
      const result = await shell.exec("sqlite3 :memory:", {stdin: `SELECT json_valid('${doc}',2);`});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, depth === 1000 ? "1\n" : "0\n", ""]);
    }
    for (const expression of ["json('{a:}')", "json_extract('{a:}','$.a')", "json_set('{a:}','$.a',1)", "json_patch('{a:}','{}')"]) {
      const result = await shell.exec("sqlite3 :memory:", {stdin: `SELECT ${expression};`});
      assert.notEqual(result.exitCode, 0, expression);
      assert.match(result.stderr, /malformed JSON/);
    }
    const jq = await shell.exec("jq .", {stdin: "{a:1}"});
    assert.notEqual(jq.exitCode, 0);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
