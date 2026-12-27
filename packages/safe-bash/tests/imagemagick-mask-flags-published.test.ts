import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";
import fixtures from "../../safe-bash-command-imagemagick-wasm/src/fixtures/psd-mask-flags.json" with { type: "json" };

for (const name of ["v1-d8-flags8-bg0-c0", "v2-d16-flags9-bg255-c3", "v1-d8-flags11-bg0-c1", "v2-d16-density128-c3"]) {
  test(`bundled magick applies Photoshop mask flags: ${name}`, async () => {
    const fixture = fixtures.find(fixture => fixture.name === name);
    assert.ok(fixture);
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    const input = Buffer.from(fixture.input, "base64");
    const filename = "/in." + fixture.extension;
    try {
      await writeFuseFile(fs, filename, input);
      const result = await shell.exec(`magick '${filename}[1]' ${fixture.floating ? "-define quantum:format=floating-point" : ""} -depth ${fixture.depth} -endian MSB rgba:/out.raw`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const actual = Buffer.from(await readFuseFile(fs, "/out.raw"));
      const expected = Buffer.from(fixture.pixels, "hex");
      assert.equal(actual.length, expected.length);
      if (fixture.floating) {
        for (let offset = 0; offset < expected.length; offset += 4) {
          assert.ok(Math.abs(actual.readFloatBE(offset) - expected.readFloatBE(offset)) <= 1e-6,
            `sample ${offset / 4}: ${actual.readFloatBE(offset)} != ${expected.readFloatBE(offset)}`);
        }
      } else {
        assert.deepEqual(actual, expected);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, filename)), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
