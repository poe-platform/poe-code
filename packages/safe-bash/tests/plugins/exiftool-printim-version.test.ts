import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool preserves the PrintIM version string in numeric JSON", async t => {
  // One IFD0 PrintIM entry containing a 16-byte header with no records.
  const input = Buffer.from("ffd8ffe1003245786966000049492a00080000000100a5c40700100000001a000000000000005072696e74494d003033303000000000ffd9", "hex");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/print.jpg", input);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("exiftool -j -n -PrintIMVersion /print.jpg");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "/print.jpg", PrintIMVersion: "0300" }]);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/print.jpg")), input);
});
