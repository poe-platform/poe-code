import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";

// SQLite 3.43/3.51 always renders framed headings without changing .headers.
const frames = {
  table: "+---+\n| n |\n+---+\n| 1 |\n+---+\n",
  box: "┌───┐\n│ n │\n├───┤\n│ 1 │\n└───┘\n",
  markdown: "| n |\n|---|\n| 1 |\n",
};
for (const [mode, frame] of Object.entries(frames)) {
  for (const [prefix, tail] of [["", "2\n"], [".headers off\n", "2\n"], [".headers on\n", "n\n2\n"]]) {
    test(`sqlite ${mode} preserves ${JSON.stringify(prefix)} across mode switches`, async () => {
      const input = `${prefix}.mode ${mode}\nSELECT 1 AS n;\n.mode list\nSELECT 2 AS n;\n`;
      const args = [":memory:"];
      const expected = frame + tail;
      assert.equal(evalSyncSqlite3(new TextEncoder().encode(input), args), expected);
      let stdout = "", stderr = "";
      const result = await createSqlite3Command().execute({
        command: "sqlite3", ...createCommandArguments(args), cwd: "/", env: {},
        fs: createMemoryFileSystem().fuse!, stdin: toByteSource(input), signal: new AbortController().signal,
        stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
      });
      assert.deepEqual([result.exitCode, stdout, stderr], [0, expected, ""]);
    });
  }
  for (const [flags, tail] of [
    [[`-${mode}`], "2\n"], [["-noheader", `-${mode}`], "2\n"], [[`-${mode}`, "-noheader"], "2\n"],
    [["-header", `-${mode}`], "n\n2\n"], [[`-${mode}`, "-header"], "n\n2\n"],
  ] as const) {
    test(`sqlite startup ${flags.join(" ")} preserves header state`, async () => {
      const input = "SELECT 1 AS n;\n.mode list\nSELECT 2 AS n;\n";
      const args = [...flags, ":memory:"];
      const expected = frame + tail;
      assert.equal(evalSyncSqlite3(new TextEncoder().encode(input), args), expected);
      let stdout = "", stderr = "";
      const result = await createSqlite3Command().execute({
        command: "sqlite3", ...createCommandArguments(args), cwd: "/", env: {},
        fs: createMemoryFileSystem().fuse!, stdin: toByteSource(input), signal: new AbortController().signal,
        stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
      });
      assert.deepEqual([result.exitCode, stdout, stderr], [0, expected, ""]);
    });
  }
}
