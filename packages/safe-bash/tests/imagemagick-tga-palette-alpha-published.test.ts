import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";
import fixtures from "../../safe-bash-command-imagemagick-wasm/src/fixtures/tga-palette-alpha.json" with { type: "json" };

for (const fixture of fixtures) test(`bundled magick preserves TGA ${fixture.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  const input = Buffer.from(fixture.input, "base64");
  try {
    await writeFuseFile(fs, "/in.tga", input);
    await writeFuseFile(fs, "/out.raw", Buffer.from("sentinel"));
    const result = await shell.exec("magick /in.tga -depth 8 rgba:/out.raw");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/out.raw")).toString("hex"), fixture.rgba);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.tga")), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
