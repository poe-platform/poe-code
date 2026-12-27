import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";
import fixtures from "../../safe-bash-command-imagemagick-wasm/src/fixtures/mat-incomplete.json" with { type: "json" };

for (const fixture of fixtures.filter(({ size }) => size >= 32)) {
  test(`bundled MAT rejects incomplete ${fixture.size}x${fixture.size} decompression`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    const input = Buffer.from(fixture.source, "base64");
    try {
      await writeFuseFile(fs, "/plain.mat", Buffer.concat([input.subarray(0, 128), inflateSync(input.subarray(136))]));
      await writeFuseFile(fs, "/in.mat", input);
      const plain = await shell.exec("magick mat:/plain.mat -depth 8 rgba:/out.raw");
      assert.equal(plain.exitCode, 0, plain.stderr);
      const expected = Buffer.from(await readFuseFile(fs, "/out.raw"));
      assert.equal(expected.length, fixture.size ** 2 * 4);
      for (const command of [
        "magick mat:/in.mat -depth 8 rgba:/out.raw",
        "magick mat:- -depth 8 rgba:/out.raw < /in.mat",
      ]) {
        await writeFuseFile(fs, "/out.raw", Buffer.from("sentinel"));
        const result = await shell.exec(command, { signal: AbortSignal.timeout(10000) });
        const output = Buffer.from(await readFuseFile(fs, "/out.raw"));
        if (result.exitCode === 0) {
          assert.equal(result.stderr, "");
          assert.deepEqual(output, expected);
        } else {
          assert.match(result.stderr, /unable to uncompress image/i);
          assert.equal(output.toString(), "sentinel");
        }
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mat")), input);
      }
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
