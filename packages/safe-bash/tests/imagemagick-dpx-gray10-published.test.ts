import assert from "node:assert/strict";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";
import fixtures from "../../safe-bash-command-imagemagick-wasm/src/fixtures/dpx-gray10.json" with { type: "json" };

test("bundled magick preserves little-endian gray10 sample order and row tails", async () => {
  const fixture = fixtures.find(fixture => fixture.name === "gray10-a-w8-LSB");
  assert.ok(fixture);
  const input = gunzipSync(Buffer.from(fixture.input, "base64"));
  const expected = Buffer.from(fixture.pixels, "base64");
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/in.dpx", input);
    assert.partialDeepStrictEqual(await shell.exec("magick in.dpx -format '%wx%h' -write info: -set colorspace RGB -define quantum:format=floating-point -depth 32 -endian MSB rgba:out.raw"),
      { exitCode: 0, stdout: "8x3", stderr: "" });
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.dpx")), input);
    const actual = Buffer.from(await readFuseFile(fs, "/out.raw"));
    assert.equal(actual.length, expected.length);
    for (let offset = 0; offset < expected.length; offset += 4) {
      assert.ok(Math.abs(actual.readFloatBE(offset) - expected.readFloatBE(offset)) <= 1 / 65535,
        `sample ${offset / 4}`);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
