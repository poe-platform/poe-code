import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/index.js";
import { imagemagickCommands } from "../../src/commands/imagemagick/portable.js";

const cases = [
  { depth: 2, hex: "00030002000240000201000000ff00001c00b000", colors: [255,170,0,85,0,255].map(value => [value,value,value]) },
  { depth: 4, hex: "00030002000240000401000000ff000001f02f00", colors: [255,238,0,221,0,255].map(value => [value,value,value]) },
  { depth: 8, hex: "00030002000440000801000000ff0000000300ff00000100ff00020000ff0001020002010000", colors: [[255,0,0],[0,255,0],[0,0,255],[0,0,255],[0,255,0],[255,0,0]] },
];
for (const { depth, hex, colors } of cases) test(`bundled magick decodes ${depth}-bit indexed Palm through PNG`, async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/input.palm", new Uint8Array(Buffer.from(hex, "hex")));
    for (const command of ["magick /input.palm /back.png", "magick /back.png -depth 8 rgba:/back.rgba"]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    assert.deepEqual(await readFuseFile(fs, "/back.rgba"), Uint8Array.from(colors.flatMap(color => [...color, 255])));
  } finally { await shell.dispose(); await fs.destroy(); }
});
