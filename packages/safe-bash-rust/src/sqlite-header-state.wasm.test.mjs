import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite3 framed modes preserve session headers`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const [mode, frame] of [
      ["table", "+---+\n| n |\n+---+\n| 1 |\n+---+\n"],
      ["box", "┌───┐\n│ n │\n├───┤\n│ 1 │\n└───┘\n"],
      ["markdown", "| n |\n|---|\n| 1 |\n"],
    ]) {
      for (const [flags, prefix, tail] of [
        ["", "", "2\n"],
        ["", ".headers off\n", "2\n"],
        ["", ".headers on\n", "n\n2\n"],
        [`-noheader -${mode}`, "", "2\n"],
        [`-${mode} -noheader`, "", "2\n"],
        [`-header -${mode}`, "", "n\n2\n"],
        [`-${mode} -header`, "", "n\n2\n"],
      ]) {
        const input = `${prefix}${flags ? "" : `.mode ${mode}\n`}SELECT 1 AS n;\n.mode list\nSELECT 2 AS n;\n`;
        const result = await shell.exec(`sqlite3 ${flags} :memory:`, {stdin: input});
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, frame + tail, ""], `${mode}: ${flags}: ${prefix}`);
      }
      const column = await shell.exec("sqlite3 :memory:", {stdin: `.headers off\n.mode ${mode}\n.mode column\nSELECT 1 AS n;\n`});
      assert.deepEqual([column.exitCode, column.stdout, column.stderr], [0, "1\n", ""]);
      const show = await shell.exec("sqlite3 :memory:", {stdin: `.mode ${mode}\n.show\n`});
      assert.equal(show.exitCode, 0);
      assert.ok(show.stdout.split("\n").includes("     headers: off"), show.stdout);
      const empty = await shell.exec("sqlite3 :memory:", {stdin: `.mode ${mode}\nCREATE TABLE t(n); SELECT n FROM t;\n`});
      assert.deepEqual([empty.exitCode, empty.stdout, empty.stderr], [0, "", ""]);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
