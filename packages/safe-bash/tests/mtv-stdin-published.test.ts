import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { standardCommands } from "../src/commands/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

for (const selection of ["", "[1]", "[2,0]"]) for (const mode of ["filename", "redirect", "sdk", "pipeline"]) {
  test(`bundled MTV reads ${selection || "all frames"} via ${mode}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(standardCommands()).use(imagemagickCommands());
    // Three distinct one-pixel frames, including binary NUL and newline bytes.
    const pixels = [[17, 83, 201], [0, 10, 255], [255, 0, 10]];
    const input = Buffer.concat(pixels.map(rgb => Buffer.concat([Buffer.from("1 1\n"), Buffer.from(rgb)])));
    const indices = selection === "" ? [0, 1, 2] : selection === "[1]" ? [1] : [2, 0];
    const expected = Buffer.from(indices.flatMap(index => [...pixels[index]!, 255]));
    try {
      await writeFuseFile(fs, "/in.mtv", input);
      await writeFuseFile(fs, "/out.rgba", Buffer.from("sentinel"));
      const command = (mode === "pipeline" ? "cat in.mtv | " : "")
        + `magick 'mtv:${mode === "filename" ? "in.mtv" : "-"}${selection}' -depth 8 rgba:out.rgba`
        + (mode === "redirect" ? " < in.mtv" : "");
      const result = await shell.exec(command, {
        ...(mode === "sdk" ? { stdin: input } : {}), signal: AbortSignal.timeout(10000),
      });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.rgba")), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mtv")), input);
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}
