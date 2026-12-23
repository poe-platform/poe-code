import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled ExifTool exposes SPIFF color space and compression labels and codes", async t => {
  const input = Buffer.from("ffd8ffe800225350494646000102010300000000000800000008030805010000004800000090ffd9", "hex");
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(exiftoolCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/image.jpg", input);
  for (const numeric of [false, true]) {
    const result = await shell.exec(`exiftool -j -G1 ${numeric ? "-n " : ""}-ColorSpace -Compression image.jpg`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "image.jpg",
      "SPIFF:ColorSpace": numeric ? 3 : "YCbCr, ITU-R BT 601-1, RGB",
      "SPIFF:Compression": numeric ? 5 : "JPEG",
    }]);
  }
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/image.jpg")), input);
});
