import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool reads WebP header flags in display and numeric modes", async t => {
  const fs = createMemoryFuseFileSystem();
  const bytes = new Uint8Array(Buffer.from("524946462400000057454250565038580a00000002000000010000020000414e494d06000000000000000300", "hex"));
  await writeFuseFile(fs, "/animation.webp", bytes);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const [command, expected] of [
    ["exiftool -s3 -WebP_Flags -ImageWidth -ImageHeight animation.webp", "Animation\n2\n3\n"],
    ["exiftool -n -s3 -WebP_Flags animation.webp", "2\n"],
    ["exiftool -s3 -WebP_Flags# animation.webp", "2\n"],
  ] as const) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  }
  assert.deepEqual(await readFuseFile(fs, "/animation.webp"), bytes);
});
