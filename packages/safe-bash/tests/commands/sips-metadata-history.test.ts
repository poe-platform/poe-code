import assert from "node:assert/strict";
import { it } from "node:test";
import { encodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { sipsCommands } from "../../src/commands/sips/index.js";

it("replaces JPEG metadata without retaining history through the published sips plugin", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/photo.jpg", encodeImage({
    width: 1, height: 1, channels: 3, data: Uint8Array.of(255, 0, 0, 255),
    format: "jpeg", depth: "uchar", space: "srgb", density: 72, hasAlpha: false
  }, { format: "jpeg" }).data);
  const shell = new Shell({ fs }).use(sipsCommands());
  try {
    const sizes: number[] = [];
    for (const value of ["first", "other", "final"]) {
      const result = await shell.exec(`sips -s description ${value} /photo.jpg`);
      assert.equal(result.exitCode, 0, result.stderr);
      const bytes = await readFuseFile(fs, "/photo.jpg");
      sizes.push(bytes.length);
      assert.ok(new TextDecoder().decode(bytes).includes(value));
    }
    assert.equal(new Set(sizes).size, 1);
    assert.equal((await shell.exec("sips -d description /photo.jpg")).exitCode, 0);
    const serialized = new TextDecoder().decode(await readFuseFile(fs, "/photo.jpg"));
    for (const value of ["first", "other", "final"]) assert.ok(!serialized.includes(value));
    assert.equal((await shell.exec("sips -g description /photo.jpg")).stdout, "/photo.jpg\n  description: <nil>\n");
  } finally {
    await shell.dispose();
  }
});
