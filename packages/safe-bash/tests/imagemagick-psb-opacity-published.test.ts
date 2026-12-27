import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

const fixtures = [
  {
    "name": "saved-empty-section",
    "input": "OEJQUwACAAAAAAAAAAQAAAADAAAABwAIAAMAAAAAAAAAEDhCSU0EHQAAAAAABAAAAAEAAAAAAAAADAAAAAAAAAAAAAAAAAAA////////////////////////////////////////////////////////////////////////////////////AFWq/wBVqv8AVar/AFWq/wBVqv8A",
    "pixels": "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"
  },
  {
    "name": "merged-transparency-tag",
    "input": "OEJQUwACAAAAAAAAAAQAAAADAAAABwAIAAMAAAAAAAAAAAAAAAAAAAAcAAAAAAAAAAAAAAAAOEJJTU10cm4AAAAAAAAAAAAA////////////////////////////////////////////////////////////////////////////////////AFWq/wBVqv8AVar/AFWq/wBVqv8A",
    "pixels": "ffffff00ffffff55ffffffaaffffffffffffff00ffffff55ffffffaaffffffffffffff00ffffff55ffffffaaffffffffffffff00ffffff55ffffffaaffffffffffffff00ffffff55ffffffaaffffffffffffff00"
  }
];

for (const fixture of fixtures) {
  test(`bundled magick preserves PSB ${fixture.name} opacity`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    const input = Buffer.from(fixture.input, "base64");
    try {
      await writeFuseFile(fs, "/in.psb", input);
      const result = await shell.exec("magick 'in.psb[0]' -depth 8 rgba:out.raw");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(Buffer.from(await readFuseFile(fs, "/out.raw")).toString("hex"), fixture.pixels);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.psb")), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
