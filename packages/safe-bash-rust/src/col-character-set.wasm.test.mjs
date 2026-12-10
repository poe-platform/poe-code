import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = [["a\u000eb\u000fc\n", "a\u000eb\u000fc\n"], ["\u000ea\n", "\u000ea\u000f\n"], ["a\u000e\u000fb\n", "ab\n"], ["a\u000eb\u000f\bc\n", "ac\n"], ["a\nb\u000ec\u000f\u000bd\n", "a d\nb\u000ec\u000f\n"]];
for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} col preserves character sets`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const [input, expected] of cases) {
      const result = await shell.exec("col -bx", {stdin: input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
