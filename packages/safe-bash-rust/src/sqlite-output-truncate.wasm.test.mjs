import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} sqlite output truncates on opening`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const [script, expected] of [
      [".output /result\n.print first\n.print second\n", "first\nsecond\n"],
      [".output /result\n.print first\n.output /result\n.print second\n", "second\n"],
      [".output /result\n", ""],
      [".once /result\n", ""],
      [".once /result\n.print first\n", "first\n"],
    ]) {
      await shell.exec("printf 'old\\n' > /result");
      const result = await shell.exec("sqlite3 :memory:", {stdin: script});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
      assert.equal((await shell.exec("cat /result")).stdout, expected, script);
    }
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
