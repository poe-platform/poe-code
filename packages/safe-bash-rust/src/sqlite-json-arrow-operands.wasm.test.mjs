import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/json-arrow-operands-cases.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 evaluates JSON arrow operands`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const {Shell, agentCommands, createMemoryFileSystem} = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFileSystem()}).use(agentCommands());
  }
  try {
    for (const item of cases) {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`sqlite3 ${args}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], item.args.at(-1));
    }
    const setup = await shell.exec("sqlite3 data.db", {stdin: `CREATE TABLE t(payload, extracted);
INSERT INTO t VALUES('[10,20]',NULL);
UPDATE t SET extracted=payload ->> -1;`});
    assert.deepEqual([setup.exitCode, setup.stdout, setup.stderr], [0, "", ""]);
    const reopened = await shell.exec("sqlite3 data.db 'SELECT extracted,typeof(extracted) FROM t;'");
    assert.deepEqual([reopened.exitCode, reopened.stdout, reopened.stderr], [0, "20|integer\n", ""]);
    const updated = await shell.exec("sqlite3 data.db", {stdin: "UPDATE t SET extracted=payload -> -1;"});
    assert.deepEqual([updated.exitCode, updated.stdout, updated.stderr], [0, "", ""]);
    const persisted = await shell.exec("sqlite3 data.db 'SELECT extracted,typeof(extracted) FROM t;'");
    assert.deepEqual([persisted.exitCode, persisted.stdout, persisted.stderr], [0, "20|text\n", ""]);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
