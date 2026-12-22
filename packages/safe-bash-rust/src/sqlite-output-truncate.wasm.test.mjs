import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

test(`Rust sqlite output truncates on opening`, async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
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
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
