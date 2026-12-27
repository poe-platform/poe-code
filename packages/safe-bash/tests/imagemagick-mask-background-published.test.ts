import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";
import fixtures from "../../safe-bash-command-imagemagick-wasm/src/fixtures/psd-mask-background.json" with { type: "json" };

for (const name of ["v1-d8-flags0-bg255-c0", "v2-d16-flags1-bg255-c1", "v1-d8-flags0-bg0-c0", "v2-d16-flags3-bg255-c1"]) {
  test(`bundled magick preserves layer mask background: ${name}`, async () => {
    const fixture = fixtures.find(fixture => fixture.name === name);
    assert.ok(fixture);
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    const input = Buffer.from(fixture.input, "base64");
    const filename = "/in." + fixture.extension;
    try {
      await writeFuseFile(fs, filename, input);
      const result = await shell.exec(`magick '${filename}[1]' -depth ${fixture.depth} -endian MSB rgba:/out.raw`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), Buffer.from(fixture.pixels, "hex"));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, filename)), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
