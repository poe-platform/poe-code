import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";

test("bundled ExifTool reads Ducky Quality directly and in command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(exiftoolCommands()).use(printfCommands());
  t.after(() => shell.dispose());
  const input = new Uint8Array([255, 216, 255, 236, 0, 17, 68, 117, 99, 107, 121, 0, 1, 0, 4, 0, 0, 0, 81, 0, 0, 255, 217]);
  await writeFuseFile(fs, "/image.jpg", input);
  for (const [command, expected] of [
    ["exiftool -s3 -Ducky:Quality image.jpg", "81%\n"],
    ["printf '%s\\n' \"$(exiftool -s3 -n -Ducky:Quality image.jpg)\"", "81\n"],
  ] as const) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
  }
  assert.deepEqual(await readFuseFile(fs, "/image.jpg"), input);
});
