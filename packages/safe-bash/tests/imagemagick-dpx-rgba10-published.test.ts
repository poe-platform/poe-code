import assert from "node:assert/strict";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";
import fixtures from "../../safe-bash-command-imagemagick-wasm/src/fixtures/dpx-rgba10.json" with { type: "json" };

for (const endian of ["big", "little"]) {
  test(`bundled magick preserves RGBA10 endpoints (${endian} endian)`, async () => {
    const fixture = fixtures.find(fixture => fixture.name === `rgba10-endpoints-${endian}`);
    assert.ok(fixture);
    const input = gunzipSync(Buffer.from(fixture.input, "base64"));
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
      await writeFuseFile(fs, "/in.dpx", input);
      const result = await shell.exec("magick in.dpx -set colorspace RGB -define quantum:format=floating-point -depth 32 -endian MSB rgba:out.raw");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const actual = Buffer.from(await readFuseFile(fs, "/out.raw"));
      assert.equal(actual.length, Buffer.from(fixture.pixels, "base64").length);
      assert.deepEqual([actual.readFloatBE(0), actual.readFloatBE(4), actual.readFloatBE(12)], [0, 1, 1]);
      assert.ok(Math.abs(actual.readFloatBE(8) - 512 / 1023) <= 1 / 65535);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.dpx")), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
