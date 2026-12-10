import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq sub computes strings from alias names`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    // TypeScript controls use matching names/values; its different-target alias
    // behavior is separate from the Rust computed-result regression.
    for (const target of runtime === "Rust" ? ["abc", "xxx"] : ["abc"]) {
      for (const [expression, expected] of [
        ['sub("z"; "x")', "abc"],
        ['sub("b"; "x")', "axc"],
        ['sub("a"; "a")', "abc"],
        ['sub("x"; "y")', "abc"],
      ]) {
        const command = `yq -o=json -I=0 '.r | ${expression}'`;
        const options = {stdin: `a: &abc ${target}\nr: *abc\n`};
        const result = await shell.exec(command, options);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, JSON.stringify(expected) + "\n", ""], `${target}: ${expression}`);
        if (runtime === "Rust") {
          const sync = shell.execSync(command, options.stdin);
          assert.deepEqual([sync.exitCode, sync.stdout, sync.stderr], [0, JSON.stringify(expected) + "\n", ""]);
        }
      }
    }
    for (const [expression, expected] of [["trim", "abc"], ["upcase", "ABC"], ["downcase", "abc"]]) {
      const result = await shell.exec(`yq -o=json -I=0 '.r | ${expression}'`, {stdin: "a: &abc abc\nr: *abc\n"});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, JSON.stringify(expected) + "\n", ""]);
    }
    for (const [input, expected] of [["'abc'", "'abc'\n"], ['"abc"', '"abc"\n'], ["abc", "abc\n"]]) {
      const result = await shell.exec(`yq -r=false 'sub("z"; "x")'`, {stdin: input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
