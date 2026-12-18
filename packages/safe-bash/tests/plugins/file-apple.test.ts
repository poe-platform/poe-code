import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { basicCommands } from "../../src/commands/basic.js";
import { fileCommands } from "../../src/commands/file/index.js";

test("bundled file reports GIF creator/type through shell execution and substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/blob.bin", Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64"));
  const shell = new Shell({ fs, cwd: "/" }).use(fileCommands());
  for (const command of basicCommands()) shell.register(command);
  t.after(() => shell.dispose());
  for (const command of ["file -b --apple /blob.bin", 'echo "$(file -b --apple /blob.bin)"']) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "8BIMGIFf\n");
  }
});
