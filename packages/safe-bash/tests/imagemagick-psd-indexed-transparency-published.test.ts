import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";
import fixtures from "../../safe-bash-command-imagemagick-wasm/src/fixtures/psd-indexed-transparency.json" with { type: "json" };

for (const fixture of fixtures.filter(({ name }) =>
  name === "v1-colors256-transparent0-c0" || name === "v2-colors16-transparent15-c1")) {
  test(`bundled magick preserves indexed transparency: ${fixture.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    const input = Buffer.from(fixture.input, "base64");
    const filename = `/in.${fixture.extension}`;
    try {
      await writeFuseFile(fs, filename, input);
      const result = await shell.exec(`magick '${filename}[0]' -depth 8 rgba:/out.raw`);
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
