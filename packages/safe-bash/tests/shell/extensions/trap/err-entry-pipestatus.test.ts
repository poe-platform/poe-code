import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { Shell } from "../../../../src/shell/shell.js";

// Recorded GNU Bash behavior; no reference process is run by these tests.
for (const [command, stages, retry] of [
  ["(( PIPESTATUS[1] == 0 ))", "0 1 0", "retry-transform\n"],
  ["[[ ${PIPESTATUS[1]} == 0 ]]", "0 1 0", "retry-transform\n"],
  ["false", "1", ""],
] as const) {
  for (const [source, stdout] of [
    [`${command} & wait "$!" || :`, command === "false" ? "" : `err 1 [${stages}]\n`],
    [`true | ${command}; echo "after $? [\${PIPESTATUS[*]}]"`, `${command === "false" ? "" : `err 1 [${stages}]\n`}err 1 [0 1]\nafter 1 [0 1]\n`],
  ]) {
    test(`ERR entry pipeline statuses in terminal command: ${source}`, async context => {
      const shell = new Shell({ fs: createMemoryFuseFileSystem(), backgroundJobs: true });
      context.after(() => shell.dispose());
      for (const command of basicCommands()) shell.register(command);
      const result = await shell.exec(`set -E; trap 'echo "err $? [\${PIPESTATUS[*]}]"' ERR; true | false | true; ${source}`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""]);
    });
  }
  for (const materialized of [false, true]) {
    for (const errexit of [false, true]) {
      test(`ERR entry pipeline statuses: ${command} (materialized=${materialized}, errexit=${errexit})`, async context => {
        const shell = new Shell({ fs: createMemoryFuseFileSystem() });
        context.after(() => shell.dispose());
        for (const command of basicCommands()) shell.register(command);
        const result = await shell.exec([
          materialized ? "other=(value)" : ":",
          errexit ? "set -e" : "set +e",
          `trap 'failed=("\${PIPESTATUS[@]}"); if (( failed[1] )); then echo retry-transform; fi' ERR`,
          `trap 'echo "exit=$? stages=\${PIPESTATUS[*]} recorded=\${failed[*]}"' EXIT`,
          "true | false | true",
          command,
          'echo "after=$? stages=${PIPESTATUS[*]} recorded=${failed[*]}"',
        ].join("; "));
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [
          errexit ? 1 : 0,
          errexit
            ? `${retry}exit=1 stages=${stages} recorded=${stages}\n`
            : `${retry}after=1 stages=1 recorded=${stages}\nexit=0 stages=0 recorded=${stages}\n`,
          "",
        ]);
      });
    }
  }
}
