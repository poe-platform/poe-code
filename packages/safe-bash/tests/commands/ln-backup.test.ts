import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { linkFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { filesystemCommands } from "../../src/commands/filesystem.js";

const bytes = (text: string) => new TextEncoder().encode(text);
for (const symbolic of [false, true]) {
  for (const collision of [false, true]) test(`ln backup preserves the old inode (symbolic=${symbolic}, backup aliases destination=${collision})`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", bytes("source")); await writeFuseFile(fs, "/output", bytes("old"));
    await linkFusePath(fs, "/output", collision ? "/output~" : "/alias");
    const original = await fs.lookup(fs.root, bytes("output"));
    try {
      const args = createCommandArguments([symbolic ? "-sb" : "-b", "/input", "/output"]);
      const ln = filesystemCommands().find(command => command.name === "ln")!;
      const result = await ln.execute({ command: "ln", args: args.args, argumentValues: args, fs, cwd: "/", env: {},
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} }, signal: new AbortController().signal });
      assert.equal(result.exitCode, collision ? 1 : 0);
      assert.deepEqual(await readFuseFile(fs, "/output"), bytes(collision ? "old" : "source"));
      const backup = await fs.lookup(fs.root, bytes("output~"));
      try { assert.equal(await fs.sameInode!(backup.ino, original.ino), true); }
      finally { await fs.forget(backup.ino, 1); }
      assert.deepEqual(await readFuseFile(fs, "/output~"), bytes("old"));
    } finally { await fs.forget(original.ino, 1); await fs.destroy(); }
  });
}
