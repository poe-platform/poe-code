import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool stops at PNG IDAT directly and in command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const after = new Uint8Array(Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000b49444154789c6360000200000500017a5eab3f0000000a744558745469746c65004c617465640033ca0000000049454e44ae426082", "hex"));
  const before = new Uint8Array(Buffer.concat([after.subarray(0, 33), after.subarray(56, 78), after.subarray(33, 56), after.subarray(78)]));
  await writeFuseFile(fs, "/after.png", after);
  await writeFuseFile(fs, "/before.png", before);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const [command, expected] of [
    ["exiftool -fast2 -s3 -Title after.png", ""],
    ["exiftool -fast2 -s3 -Title before.png", "Late\n"],
    ["exiftool -s3 -Title after.png", "Late\n"],
    ['value=$(exiftool -fast2 -s3 -Title after.png); exiftool -p "[$value]" before.png', "[]\n"],
  ] as const) {
    const result = await shell.exec(command);
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, { exitCode: 0, stdout: expected, stderr: "" });
  }
  assert.deepEqual(await readFuseFile(fs, "/after.png"), after);
  assert.deepEqual(await readFuseFile(fs, "/before.png"), before);
});
