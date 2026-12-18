import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";
import { dfCommands } from "../../src/commands/df/index.js";

test("bundled df formats sizes directly and in command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(printfCommands()).use(dfCommands({ mounts: [{
    source: "disk", fstype: "vfs", target: "/", totalBytes: 1048575, usedBytes: 1025,
    availableBytes: 12345, totalInodes: 10, usedInodes: 2,
  }] }));
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const human = " Size  Used\n 1.0M  1.1K\n";
  for (const [script, stdout] of [
    ["df -h --output=size,used", human],
    ['printf "%s\\n" "$(df -Bhuman-readable --output=size,used)"', human],
    ["LC_ALL=de_DE.UTF-8 df -h --output=used", " Used\n 1,1K\n"],
    ['LC_ALL=en_US.UTF-8 df -B"\'1" --output=avail', " Avail\n12,345\n"],
    ["df -B1E --output=used", " Used\n    1\n"],
  ]) {
    const result = await shell.exec(script!);
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr },
      { exitCode: 0, stdout, stderr: "" });
  }
});
