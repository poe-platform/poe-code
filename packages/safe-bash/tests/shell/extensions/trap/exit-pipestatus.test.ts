import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { Shell } from "../../../../src/shell/shell.js";

// Recorded GNU Bash 5.3.20 behavior; no reference process is run by these tests.
for (const [name, source, exitCode, stdout] of [
  ["explicit exit lets the handler request a retry", "trap 'if (( PIPESTATUS[0] )); then echo retry; exit 9; else echo complete; fi' EXIT; false | true; exit 0", 9, "retry\n"],
  ["end of input lets the handler request a retry", "trap 'if (( PIPESTATUS[0] )); then echo retry; exit 9; else echo complete; fi' EXIT; false | true", 9, "retry\n"],
  ["successful pipeline completes", "trap 'if (( PIPESTATUS[0] )); then echo retry; exit 9; else echo complete; fi' EXIT; true | true; exit 0", 0, "complete\n"],
  ["exit status is separate from pipeline statuses", "trap 'echo \"status $? [${PIPESTATUS[*]}]\"' EXIT; false | true; exit 7", 7, "status 7 [1 0]\n"],
  ["RETURN preserves the preceding status and pipeline statuses", "f(){ trap 'echo \"$? [${PIPESTATUS[*]}]\"' RETURN; false | true; return 7; }; f; echo \"$?\"", 0, "0 [1 0]\n7\n"],
] as const) {
  test(`trap pipeline status: ${name}`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) shell.register(command);
    const result = await shell.exec(source);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [exitCode, stdout, ""]);
  });
}
