import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { whichCommands } from "../../src/commands/which/index.js";
import { FsError } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("which skips filesystem errors through the shell command adapter", async (t) => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/bin");
  await writeFuseFile(fs, "/bin/demo", new Uint8Array(), { mode: 0o755 });
  const lookup = fs.lookup.bind(fs);
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    if (new TextDecoder().decode(args[1]) === "bad") throw new FsError("EIO");
    return lookup(...args);
  });
  const shell = new Shell({ fs, cwd: "/", env: { PATH: "/bad:/bin" } }).use(whichCommands());
  try {
    for (const command of ["which demo", "which -a demo", "which -s demo", "which missing demo"]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, command.includes("missing") ? 1 : 0);
      assert.equal(result.stdout, command.includes("-s") ? "" : "/bin/demo\n");
      assert.equal(result.stderr, "");
    }
  } finally {
    await shell.dispose();
  }
});
