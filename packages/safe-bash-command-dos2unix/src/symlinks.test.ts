import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { createDos2unixCommands } from "./index.js";

for (const command of createDos2unixCommands()) {
  test(`${command.name} replaces symlinks through its published engine`, async context => {
    const fs = createMemoryFuseFileSystem();
    context.after(() => fs.destroy());
    const input = command.name === "dos2unix" ? "a\r\n" : "a\n";
    await writeFuseFile(fs, "/target", Buffer.from(input));
    await symlinkFusePath(fs, "target", "/link");
    const result = await command.execute({
      command: command.name, args: ["-q", "--replace-symlink", "link"], fs, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes) { assert.fail(Buffer.from(bytes).toString()); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal((await statFusePath(fs, "/link", { followFinal: false })).type, "file");
    assert.equal(Buffer.from(await readFuseFile(fs, "/target")).toString(), input);
    assert.equal(Buffer.from(await readFuseFile(fs, "/link")).toString(), command.name === "dos2unix" ? "a\n" : "a\r\n");
  });
}
