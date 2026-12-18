import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool emits tab lists directly and in command substitutions", async t => {
  const fs = createMemoryFuseFileSystem();
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAAC3RFWHRUaXRsZQBIZWxsb83PwM8AAAARdEVYdERlc2NyaXB0aW9uAFdvcmxkC2fZ1QAAAAxJREFUeJxj+M/AAAADAQEAyf6S7wAAAABJRU5ErkJggg==", "base64");
  await writeFuseFile(fs, "/a.png", png);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const [script, stdout] of [
    ["exiftool -s -t -Title -Description a.png", "Title\tHello\nDescription\tWorld\n"],
    ['value=$(exiftool -s -tab -Title a.png); exiftool -p "$value" a.png', "Title\tHello\n"],
    ["exiftool -t -S -Title -MissingTag -Description a.png", "Hello\tWorld\n"],
    ["exiftool -T -Title -MissingTag -Description a.png", "Hello\t-\tWorld\n"],
    ["exiftool -s -t -f -Title -Title a.png", "Title\tHello\nTitle\tHello\n"],
  ]) {
    const result = await shell.exec(script!);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
  }
  assert.deepEqual(await readFuseFile(fs, "/a.png"), new Uint8Array(png));
});
