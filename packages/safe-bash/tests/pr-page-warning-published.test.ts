import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { prCommands } from "../src/commands/pr/index.js";
import { printfCommands } from "../src/commands/printf/index.js";

test("bundled pr preserves starting-page warnings through Shell execution", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(prCommands()).use(printfCommands());
  try {
    await writeFuseFile(fs, "/one", Buffer.from("line\n"));
    await writeFuseFile(fs, "/two", Buffer.from("1\n2\n3\n4\n"));
    // Recorded GNU coreutils 9.4 stdout, stderr and status.
    const cases = [
      { script: "printf 'line\\n' | pr -t -l3 +2", stdout: "", stderr: "pr: starting page number 2 exceeds page count 1\n", exitCode: 0 },
      { script: "pr -r -t -l3 --pages=2:3 < one", stdout: "", stderr: "pr: starting page number 2 exceeds page count 1\n", exitCode: 0 },
      { script: "pr -t -l3 +1 one", stdout: "line\n", stderr: "", exitCode: 0 },
      { script: "printf '1\\n2\\n3\\n' | pr -t -l3 +2", stdout: "", stderr: "", exitCode: 0 },
      { script: "pr -t -l3 +2 one two", stdout: "4\n", stderr: "pr: starting page number 2 exceeds page count 1\n", exitCode: 0 },
      { script: "pr -r -m -t -l3 +4 one two", stdout: "", stderr: "pr: starting page number 4 exceeds page count 2\n", exitCode: 0 },
      { script: "pr -t -l3 +2 one missing", stdout: "", stderr: "pr: starting page number 2 exceeds page count 1\npr: missing: No such file or directory\n", exitCode: 1 },
      { script: "pr -r -t -l3 +2 one missing", stdout: "", stderr: "pr: starting page number 2 exceeds page count 1\n", exitCode: 1 },
    ];
    for (const { script, ...expected } of cases) {
      // Run twice so cached synchronous evaluation cannot swallow diagnostics.
      for (let attempt = 0; attempt < 2; attempt++) {
        const { stdout, stderr, exitCode } = await shell.exec(script);
        assert.deepEqual({ stdout, stderr, exitCode }, expected, script);
      }
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
