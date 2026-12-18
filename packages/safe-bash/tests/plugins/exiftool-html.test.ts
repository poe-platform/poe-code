import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool emits escaped HTML directly and in command substitutions", async t => {
  const fs = createMemoryFuseFileSystem();
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000c744558745469746c65004126423c433e35490c850000000b49444154789c6360000200000500017a5eab3f0000000049454e44ae426082", "hex");
  await writeFuseFile(fs, "/a.png", png);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const script of [
    "exiftool -h -Title a.png",
    'value=$(exiftool -htmlFormat -Title a.png); exiftool -p "$value" a.png',
  ]) {
    const result = await shell.exec(script);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "<table>\n<tr><td>Title</td><td>A&amp;B&lt;C&gt;</td></tr>\n</table>\n");
    assert.equal(result.stderr, "");
  }
  assert.deepEqual(await readFuseFile(fs, "/a.png"), new Uint8Array(png));
});
