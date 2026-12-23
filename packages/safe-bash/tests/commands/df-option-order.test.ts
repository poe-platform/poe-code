import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";
import { dfCommands } from "../../src/commands/df/index.js";

test("bundled df honors POSIX option order directly and in substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(printfCommands()).use(dfCommands({ mounts: [{
    source: "disk", fstype: "vfs", target: "/", totalBytes: 8192, usedBytes: 2048,
    totalInodes: 10, usedInodes: 2,
  }] }));
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const header = "Filesystem     512B-blocks  Used Available Use% Mounted on\n";
  const row = "disk                    16     4        12  25% /\n";
  const missing = await shell.exec("POSIXLY_CORRECT= df / -i");
  assert.equal(missing.exitCode, 1);
  assert.equal(missing.stderr, "df: -i: No such file or directory\n");
  assert.equal(missing.stdout, header + row);

  await writeFuseFile(fs, "/-i", new Uint8Array());
  for (const command of ["POSIXLY_CORRECT= df / -i", 'export POSIXLY_CORRECT=; printf "%s\\n" "$(df / -i)"']) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, header + row + row);
  }
});
