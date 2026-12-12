import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { agentCommands } from "../../../../src/index.js";
import type { ShellExtension } from "../../../../src/shell/extensions.js";
import { jobsExtension } from "../../../../src/shell/extensions/jobs/index.js";
import { Shell } from "../../../../src/shell/shell.js";

for (const reference of [
  { id: 1, source: '! true & wait "$!"; printf \'wait:%s\\n\' "$?"', stdoutHex: "776169743a300a", waitStatus: 0 },
  { id: 2, source: '! false & wait "$!"; printf \'wait:%s\\n\' "$?"', stdoutHex: "776169743a310a", waitStatus: 1 },
  { id: 3, source: ': && ! true & wait "$!"; printf \'wait:%s\\n\' "$?"', stdoutHex: "776169743a310a", waitStatus: 1 },
  { id: 4, source: ': && ! false & wait "$!"; printf \'wait:%s\\n\' "$?"', stdoutHex: "776169743a300a", waitStatus: 0 },
]) {
    test(`qualified native4 case ${reference.id} wait bytes with adapted EXIT observer`, async context => {
      const exits: number[] = [];
      const observer = (child: boolean): ReturnType<ShellExtension["create"]> => ({
        builtins: [],
        fork: () => observer(true),
        event(event, invocation) {
          if (child && event === "exit") exits.push(invocation.status);
        },
      });
      const shell = new Shell({
        fs: (createMemoryFuseFileSystem()),
        extensions: [jobsExtension(), { name: "completion-review", create: () => observer(false) }],
      }).use(agentCommands());
      context.after(() => shell.dispose());
      const result = await shell.exec(reference.source);
      assert.deepEqual({ status: result.exitCode, stdout: Buffer.from(result.stdoutBytes), stderr: Buffer.from(result.stderrBytes), exits }, {
        status: 0, stdout: Buffer.from(reference.stdoutHex, "hex"), stderr: Buffer.alloc(0), exits: [reference.waitStatus],
      });
    });
}
