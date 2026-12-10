import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite preserves CSV field bytes and native record endings`, async () => {
  for (const [flags, setup, ending] of [["", ".mode csv\n", "\r\n"], ["-csv", "", "\n"], ["-csv", ".mode csv\n", "\r\n"]]) {
    for (const output of ["", ".once /result.csv\n", ".output /result.csv\n"]) {
      for (const sql of [
        "SELECT 'a'||char(10)||'b'||char(13)||char(10)||'\"c' AS value;",
        "CREATE TABLE t(x); INSERT INTO t VALUES('a'||char(10)||'b'||char(13)||char(10)||'\"c') RETURNING x;",
      ]) {
        let shell;
        if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
        else {
          const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
          shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
        }
        try {
          const input = `${setup}${output}${sql}\n.output stdout\n.print done\n`;
          const result = await shell.exec(`sqlite3 ${flags} :memory:`, {stdin: input});
          const csv = `"a\nb\r\n""c"${ending}`;
          assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, output ? "done\n" : `${csv}done\n`, ""]);
          if (output) assert.equal((await shell.exec("cat /result.csv")).stdout, csv);
          if (runtime === "Rust") assert.equal(shell._companion, null);
        } finally {await shell.dispose();}
      }
    }
  }
});
