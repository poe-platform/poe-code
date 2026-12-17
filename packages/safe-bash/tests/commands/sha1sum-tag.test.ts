import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createSha1sumCommand } from "../../src/commands/sha1sum/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled sha1sum lets a later tag override text mode", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, commands: new CommandRegistry([createSha1sumCommand()]) });
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  // Recorded GNU coreutils output for empty stdin; option order is significant.
  const tagged = "SHA1 (-) = da39a3ee5e6b4b0d3255bfef95601890afd80709\n";
  for (const options of ["--text --tag", "--tag"]) {
    const result = await shell.exec(`sha1sum ${options}`);
    assert.deepEqual({ stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode }, {
      stdout: tagged, stderr: "", exitCode: 0,
    });
  }
  const reversed = await shell.exec("sha1sum --tag --text");
  assert.equal(reversed.stdout, "");
  assert.equal(reversed.exitCode, 1);
  assert.ok(reversed.stderr.includes("--tag does not support --text mode"), reversed.stderr);
});
