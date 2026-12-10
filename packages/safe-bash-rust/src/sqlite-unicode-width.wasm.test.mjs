import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 measures Unicode widths by output mode`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const [mode, expected] of [
      ["column", "n\n-\n😀\n"],
      ["table", "+---+\n| n |\n+---+\n| 😀 |\n+---+\n"],
      ["box", "┌───┐\n│ n │\n├───┤\n│ 😀 │\n└───┘\n"],
      ["markdown", "| n |\n|---|\n| 😀 |\n"],
    ]) {
      for (const expression of ["'😀'", "NULL", "x'f09f9880'"]) {
        const result = await shell.exec("sqlite3 :memory:", {stdin: `.headers on\n.mode ${mode}\n.nullvalue 😀\nSELECT ${expression} AS n;\n`});
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""], `${mode}: ${expression}`);
      }
    }
    for (const [input, expected] of [
      [".mode column\n.headers on\n.width -5\nSELECT '😀' AS n;\n", "    n\n-----\n    😀\n"],
      [".mode column\n.headers on\nSELECT 1 AS '😀';\n", "😀\n-\n1\n"],
      [".mode column\n.headers on\nSELECT 'é' AS n;\n", "n\n-\né\n"],
      [".mode column\n.headers on\nSELECT '界' AS n;\n", "n \n--\n界\n"],
      [".mode line\nSELECT 1 AS 'é';\n", "   é = 1\n"],
      [".mode line\nSELECT 1 AS 'é';\n", "  é = 1\n"],
      [".mode line\nSELECT 1 AS '😀';\n", " 😀 = 1\n"],
      [".mode line\nSELECT 1 AS '😀😀😀',2 AS n;\n", "😀😀😀 = 1\n           n = 2\n"],
    ]) {
      const result = await shell.exec("sqlite3 :memory:", {stdin: input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""], input);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
