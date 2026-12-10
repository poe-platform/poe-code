import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 unary plus preserves storage classes`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    const result = await shell.exec("sqlite3 :memory:", {stdin: "CREATE TABLE t(n); INSERT INTO t VALUES('1'),('01'),('hello'),(1),(1.5),(NULL),(x'31'); SELECT typeof(+n),quote(+n),typeof(+(+n)) FROM t;"});
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "text|'1'|text\ntext|'01'|text\ntext|'hello'|text\ninteger|1|integer\nreal|1.5|real\nnull|NULL|null\nblob|X'31'|blob\n", ""]);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
