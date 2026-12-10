import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite quit and exit stop scripts and preserve writes`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    let next = 0;
    for (const command of [".q", ".qu", ".qui", ".quit", ".ex", ".exi", ".exit"]) {
      for (const [argument, code] of [["", 0], ["7", 7], ["-1", 255], ["256", 0], ["abc", 0], ["0x10", 16], ["7junk", 7], ["1constructor", 1], ['"7"', 7], ['" 7"', 0], ["1K", 232], ["1KiB", 0], ["9223372036854775808", 255], ["-9223372036854775809", 0], ["0x10000000000000000", 255]]) {
        const path = `/db${next++}`;
        const input = `CREATE TABLE t(x); INSERT INTO t VALUES(1); BEGIN; INSERT INTO t VALUES(9);\n${command} ${argument}\nINSERT INTO t VALUES(2);\n.print after\n`;
        const result = await shell.exec(`sqlite3 ${path}`, {stdin: input});
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [command.startsWith(".q") ? 0 : code, "", ""], `${command} ${argument}`);
        const saved = await shell.exec(`sqlite3 ${path} 'SELECT x FROM t;'`);
        assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, "1\n", ""]);
      }
    }
    for (const [command, code] of [[".quit 7", 1], [".quit 0", 1], [".exit", 1], [".exit 0", 1], [".exit abc", 1], [".exit 7", 7], [".exit -1", 255], [".exit 256", 0], [".exit 4294967296", 1]]) {
      const result = await shell.exec("sqlite3 :memory:", {stdin: `SELECT * FROM absent;\n${command}\n.print after\n`});
      assert.equal(result.exitCode, code, command);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /no such table/u);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
