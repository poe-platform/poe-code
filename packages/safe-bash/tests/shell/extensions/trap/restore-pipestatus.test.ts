import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { Shell } from "../../../../src/shell/shell.js";

// Recorded GNU Bash behavior; no reference process is run by these tests.
for (const [name, source, exitCode, stdout] of [
  ["DEBUG preserves the retry decision", "trap ':' DEBUG; false | true; if (( PIPESTATUS[0] )); then echo retry; exit 9; fi; echo complete", 9, "retry\n"],
  ["retry without a DEBUG handler", "false | true; if (( PIPESTATUS[0] )); then echo retry; exit 9; fi; echo complete", 9, "retry\n"],
  ["ERR preserves all stages and the overall status", 'trap ":" ERR; true | false; echo "$? [${PIPESTATUS[*]}]"', 0, "1 [0 1]\n"],
  ["EXIT does not change statuses before expansion", 'trap ":" EXIT; true | false; echo "$? [${PIPESTATUS[*]}]"', 0, "1 [0 1]\n"],
  ["ERR can read the incoming stages and run another pipeline", `trap 'echo "trap $? [\${PIPESTATUS[*]}]"; false | true' ERR; true | false; echo "after $? [\${PIPESTATUS[*]}]"`, 0, "trap 1 [0 1]\nafter 1 [0 1]\n"],
  ["DEBUG can run a differently sized pipeline", `trap 'false | false | true' DEBUG; true | false; echo "$? [\${PIPESTATUS[*]}]"`, 0, "1 [0 1]\n"],
] as const) {
  for (const materialized of [false, true]) {
    test(`trap restores pipeline statuses: ${name} (${materialized ? "materialized" : "lazy"})`, async context => {
      const shell = new Shell({ fs: createMemoryFuseFileSystem() });
      context.after(() => shell.dispose());
      for (const command of basicCommands()) shell.register(command);
      const result = await shell.exec(`${materialized ? "other=(value); " : ""}${source}`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [exitCode, stdout, ""]);
    });
  }
}
