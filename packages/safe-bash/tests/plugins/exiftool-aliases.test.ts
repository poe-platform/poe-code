import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool accepts long options in shell extraction and substitutions", async t => {
  const fs = createMemoryFuseFileSystem();
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAAC3RFWHRUaXRsZQBIZWxsb83PwM8AAAARdEVYdERlc2NyaXB0aW9uAFdvcmxkC2fZ1QAAAAxJREFUeJxj+M/AAAADAQEAyf6S7wAAAABJRU5ErkJggg==", "base64");
  await writeFuseFile(fs, "/-binary", png);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("exiftool -SHORT -veryShort -short --printConv -duplicates -forcePrint -Title -MissingTag -- -binary");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "Hello\n-\n");
  assert.equal(result.stderr, "");
  const substitution = await shell.exec('value=$(exiftool -binary -Title -- -binary); exiftool -printFormat "$value" -- -binary');
  assert.equal(substitution.exitCode, 0, substitution.stderr);
  assert.equal(substitution.stdout, "Hello\n");
  assert.deepEqual(await readFuseFile(fs, "/-binary"), new Uint8Array(png));
});
