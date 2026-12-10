import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq compares alias nodes without expanding them`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const [definition, scalarEqual] of [['true', 'true\n'], ['7', 'true\n'], ['false', 'true\n'], ['"x"', 'true\n'], ['null', 'true\n'], ['[1, 2]', 'false\n'], ['{x: 1}', 'false\n']]) {
      const input = `a: &v ${definition}\nb: *v\n`;
      for (const [expression, expected] of [
        ['.b == .b', 'false\n'], ['.b != .b', 'true\n'],
        ['.b == .a', 'false\n'], ['.a == .b', 'false\n'], ['.a == .a', scalarEqual],
        ['. == .', 'false\n'], ['[.b] == [.b]', 'false\n'], ['[.b] != [.b]', 'true\n'],
        ['[.a] == [.a]', 'false\n'], ['.b as $v | $v == $v', 'false\n'],
        ['.b == $missing', 'false\n'], ['$missing == .b', 'false\n'], ['.b != $missing', 'true\n'],
        ['select(.b) | .b', '*v\n'], ['select(.b == .b) | .b', ''], ['select(.b != .b) | .b', '*v\n'],
        ['explode(.) | .b == .b', scalarEqual],
      ]) {
        const result = await shell.exec(`yq '${expression}'`, {stdin: input});
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""], `${definition}: ${expression}`);
      }
    }
    for (const [command, expected] of [
      ["yq '.a == .b'", 'true\n'], ["yq '.a != .b'", 'false\n'],
      ["yq 'select(.a == .b) | .a'", '7\n'], ["yq 'select(false) | .a'", ''],
      ["jq '.a == .b'", 'true\n'],
      ["yq '[.a] == [.a]'", 'false\n'], ["jq '[.a] == [.a]'", 'true\n'],
    ]) {
      const result = await shell.exec(command, {stdin: '{"a":7,"b":7}'});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""], command);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
