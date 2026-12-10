import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 honors negative widths`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const [mode, expected] of [
      ["column", "    n\n-----\n    1\n"],
      ["table", "+-------+\n|   n   |\n+-------+\n|     1 |\n+-------+\n"],
      ["box", "┌───────┐\n│   n   │\n├───────┤\n│     1 │\n└───────┘\n"],
      ["markdown", "|   n   |\n|-------|\n|     1 |\n"],
    ]) {
      const result = await shell.exec("sqlite3 :memory:", {stdin: `.headers on\n.mode ${mode}\n.width -5\nSELECT 1 AS n;\n`});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""], mode);
    }
    const mixed = await shell.exec("sqlite3 :memory:", {stdin: ".headers on\n.mode column\n.width -5 4\n.nullvalue NULL\nSELECT 'é' AS a, 'ok' AS b UNION ALL SELECT NULL, 'z';\n"});
    assert.deepEqual([mixed.exitCode, mixed.stdout, mixed.stderr], [0, "    a  b   \n-----  ----\n    é  ok  \n NULL  z   \n", ""]);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
