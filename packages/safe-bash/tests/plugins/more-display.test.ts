import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, moreCommands, lessCommands } from "../../src/index.js";

// util-linux more(1): -p clears the screen and takes no argument.
for (const [command, expected] of [
  ["more -p /input", "::::::::::::::\n/input\n::::::::::::::\nfirst\n\n\nmatch\n"],
  ["more -ps /input", "::::::::::::::\n/input\n::::::::::::::\nfirst\n\nmatch\n"],
  ["less -p match /input", "match\n"],
]) {
  test(`${command} preserves file operands through the shell`, async t => {
    const fs = createMemoryFuseFileSystem();
    const input = new TextEncoder().encode("first\n\n\nmatch\n");
    await writeFuseFile(fs, "/input", input);
    const shell = new Shell({ fs }).use(command!.startsWith("more ") ? moreCommands() : lessCommands());
    t.after(() => shell.dispose());
    const result = await shell.exec(command!, { stdin: "stdin\n" });
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input"), input);
  });
}
