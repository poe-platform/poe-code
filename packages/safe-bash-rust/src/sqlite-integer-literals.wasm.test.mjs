import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../../safe-bash-command-sqlite3/src/integer-literal-cases.json" with {type: "json"};

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 preserves signed integer literal boundaries`, async () => {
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
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [item.exitCode, item.stdout, item.stderr], item.args.join(" "));
    }
    const created = await shell.exec("sqlite3 /numbers.db 'CREATE TABLE numbers(n); INSERT INTO numbers VALUES(9223372036854775807),(9223372036854775808),(-9223372036854775808),(-9223372036854775809),(0xffffffffffffffff);'");
    assert.equal(created.exitCode, 0, created.stderr);
    const reopened = await shell.exec("sqlite3 /numbers.db 'SELECT typeof(n),json_array(n) FROM numbers ORDER BY rowid;'");
    assert.deepEqual([reopened.exitCode, reopened.stdout, reopened.stderr], [0,
      "integer|[9223372036854775807]\nreal|[9.22337203685478e+18]\ninteger|[-9223372036854775808]\nreal|[-9.22337203685478e+18]\ninteger|[-1]\n", ""]);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
