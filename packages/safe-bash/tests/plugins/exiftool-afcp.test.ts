import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool reads AFCP IPTC directly and in command substitution", async t => {
  // JPEG followed by an AXS! directory pointing to an IPTC ObjectName dataset.
  const bytes = new Uint8Array(Buffer.from("ffd8ffd941585321000100010000000049505443000000100000001c1c0200000200041c02050004426c7565415853210000000400000000", "hex"));
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/news.jpg", bytes);
  for (const command of [
    "exiftool -s3 -IPTC2:ObjectName news.jpg",
    'value=$(exiftool -s3 -ObjectName news.jpg); exiftool -p "$value" news.jpg',
  ]) {
    const result = await shell.exec(command);
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr },
      { exitCode: 0, stdout: "Blue\n", stderr: "" });
  }
  assert.deepEqual(await readFuseFile(fs, "/news.jpg"), bytes);
});
