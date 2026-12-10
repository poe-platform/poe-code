import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/wildcard-cases.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 expands wildcard projections`, async () => {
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
    const setup = await shell.exec("sqlite3 data.db", {stdin: "CREATE TABLE t(a,b); INSERT INTO t VALUES(1,2); CREATE VIEW v AS SELECT q.* FROM t q;"});
    assert.deepEqual([setup.exitCode, setup.stdout, setup.stderr], [0, "", ""]);
    const reopened = await shell.exec("sqlite3 -header data.db 'SELECT v.* FROM v;'");
    assert.deepEqual([reopened.exitCode, reopened.stdout, reopened.stderr], [0, "a|b\n1|2\n", ""]);
    const invalid = await shell.exec("sqlite3 data.db 'SELECT missing.* FROM t;'");
    assert.equal(invalid.exitCode, 1);
    const intact = await shell.exec("sqlite3 -header data.db 'SELECT t.* FROM t;'");
    assert.deepEqual([intact.exitCode, intact.stdout, intact.stderr], [0, "a|b\n1|2\n", ""]);
    await assert.rejects(shell.exec("sqlite3 -header data.db 'SELECT t.* FROM t;'", {limits: {maxOutputBytes: 4}}), {name: "ShellLimitError", limit: "maxOutputBytes"});
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
