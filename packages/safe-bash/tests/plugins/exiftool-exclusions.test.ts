import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { printfCommands } from "../../src/commands/printf/index.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool distinguishes tag exclusions from XML through shell execution", async t => {
  const fs = createMemoryFuseFileSystem();
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAAC3RFWHRUaXRsZQBIZWxsb83PwM8AAAARdEVYdERlc2NyaXB0aW9uAFdvcmxkC2fZ1QAAAAxJREFUeJxj+M/AAAADAQEAyf6S7wAAAABJRU5ErkJggg==", "base64");
  await writeFuseFile(fs, "/image.png", png);
  const shell = new Shell({ fs }).use(exiftoolCommands()).use(printfCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("exiftool -s3 -Title -Description -x Title /image.png");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "World\n");
  const xml = await shell.exec("exiftool -X -Title /image.png");
  assert.equal(xml.exitCode, 0, xml.stderr);
  assert.ok(xml.stdout.includes("<PNG:Title>Hello</PNG:Title>"));
  const substitution = await shell.exec('value=$(exiftool -s3 -Title -Description -x Title /image.png); printf "%s" "$value"');
  assert.equal(substitution.exitCode, 0, substitution.stderr);
  assert.equal(substitution.stdout, "World");
});
