import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/json-quoted-path-cases.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 parses quoted JSON path labels`, async () => {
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
INSERT INTO t VALUES('{"a.b":[1,2]}');
CREATE VIEW v AS SELECT j.value FROM t,json_each(t.payload,'$."a.b"') j;
`});
    assert.deepEqual([setup.exitCode, setup.stdout, setup.stderr], [0, "", ""]);
    const reopened = await shell.exec("sqlite3 data.db 'SELECT * FROM v;'");
    assert.deepEqual([reopened.exitCode, reopened.stdout, reopened.stderr], [0, "1\n2\n", ""]);
    const updated = await shell.exec("sqlite3 data.db", {stdin: `UPDATE t SET payload=json_set(payload,'$."a.b"[#]',3);`});
    assert.deepEqual([updated.exitCode, updated.stdout, updated.stderr], [0, "", ""]);
    const persisted = await shell.exec("sqlite3 data.db 'SELECT * FROM v;'");
    assert.deepEqual([persisted.exitCode, persisted.stdout, persisted.stderr], [0, "1\n2\n3\n", ""]);
    await assert.rejects(shell.exec("sqlite3 data.db 'SELECT * FROM v;'", {limits: {maxOutputBytes: 1}}), {name: "ShellLimitError", limit: "maxOutputBytes"});
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
