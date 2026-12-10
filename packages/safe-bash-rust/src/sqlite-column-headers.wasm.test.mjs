import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 honors automatic and explicit column headers`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const [flags, input, expected] of [
      ['', '.mode column\nSELECT 1 AS n;', 'n\n-\n1\n'],
      ['-column', 'SELECT 1 AS n;', '1\n'],
      ['-noheader', '.mode column\nSELECT 1 AS n;', '1\n'],
      ['-header -noheader', '.mode column\nSELECT 1 AS n;', '1\n'],
      ['-noheader -header', '.mode column\nSELECT 1 AS n;', 'n\n-\n1\n'],
      ['', '.headers off\n.mode column\nSELECT 1 AS n;', '1\n'],
      ['', '.mode column\n.headers off\n.mode list\n.mode column\nSELECT 1 AS n;', '1\n'],
      ['', '.mode column\n.mode list\nSELECT 1 AS n;', 'n\n1\n'],
      ['', '.mode column\nSELECT 1 AS a,2 AS b;', 'a  b\n-  -\n1  2\n'],
      ['', '.mode column\nCREATE TABLE t(n); SELECT n FROM t;', ''],
    ]) {
      const result = await shell.exec(`sqlite3 ${flags} :memory:`, {stdin: input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""], `${flags}: ${input}`);
    }
    for (const [prefix, expected] of [['', '     headers: on'], ['.headers off\n', '     headers: off']]) {
      const result = await shell.exec('sqlite3 :memory:', {stdin: `${prefix}.mode column\n.show\n`});
      assert.equal(result.exitCode, 0);
      assert.ok(result.stdout.split('\n').includes(expected), result.stdout);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
