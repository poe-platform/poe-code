import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite CSV quotes native byte classes`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const codepoint of [39, 127, 233, 0x1f600]) for (const returning of [false, true]) {
      const value = `a${String.fromCodePoint(codepoint)}b`;
      const expression = `char(97,${codepoint},98)`;
      const sql = returning
        ? `CREATE TABLE t(v); INSERT INTO t VALUES (${expression}) RETURNING v AS "a'b";`
        : `SELECT ${expression} AS "a'b";`;
      const result = await shell.exec("sqlite3 :memory:", {stdin: `.mode csv\n.separator | !\n.headers on\n${sql}\n`});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `"a'b"!"${value}"!`, ""]);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
