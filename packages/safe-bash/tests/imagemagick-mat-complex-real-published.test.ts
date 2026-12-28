import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";
import fixtures from "../../safe-bash-command-imagemagick-wasm/src/fixtures/mat-complex-real.json" with { type: "json" };

test("bundled MATLAB complex zero plane retains grayscale RGB channels", async () => {
  const fixture = fixtures.find(({ name, bits }) => name === "ramp" && bits === 32)!;
  const input = Buffer.from(fixture.complex, "base64");
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/in.mat", input);
    for (const source of ["mat:/in.mat", "mat:- < /in.mat"]) {
      const result = await shell.exec(`magick ${source} -depth 8 rgba:/out.rgba`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.rgba")), Buffer.from(fixture.rgba, "hex"));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mat")), input);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
