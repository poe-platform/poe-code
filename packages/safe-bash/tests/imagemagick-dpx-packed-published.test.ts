import assert from "node:assert/strict";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";
import fixtures from "../../safe-bash-command-imagemagick-wasm/src/fixtures/dpx-packed.json" with { type: "json" };

for (const name of ["d10-c1-w7-big-p0-pad0", "d12-c4-w8-little-p0-pad0"]) {
  test(`bundled magick decodes packed DPX samples: ${name}`, async () => {
    const fixture = fixtures.find(fixture => fixture.name === name);
    assert.ok(fixture);
    const input = gunzipSync(Buffer.from(fixture.input, "base64"));
    const expected = Buffer.from(fixture.pixels, "base64");
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
      await writeFuseFile(fs, "/in.dpx", input);
      const result = await shell.exec("magick in.dpx -set colorspace RGB -define quantum:format=floating-point -depth 32 -endian MSB rgba:out.raw");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const actual = Buffer.from(await readFuseFile(fs, "/out.raw"));
      assert.equal(actual.length, expected.length);
      for (let offset = 0; offset < expected.length; offset += 4) {
        assert.ok(Math.abs(actual.readFloatBE(offset) - expected.readFloatBE(offset)) <= 1 / 65535,
          `sample ${offset / 4}: ${actual.readFloatBE(offset)} != ${expected.readFloatBE(offset)}`);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.dpx")), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
