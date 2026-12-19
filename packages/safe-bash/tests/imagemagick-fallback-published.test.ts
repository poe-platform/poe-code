import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

for (const maxFileBytes of [1, 65536]) {
  test(`bundled ImageMagick bounds SVG writes at ${maxFileBytes} bytes`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = new TextEncoder().encode("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"1\" height=\"1\"><rect width=\"1\" height=\"1\" fill=\"red\"/></svg>");
    await writeFuseFile(fs, "/input.svg", input);
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands({ limits: { maxFileBytes } }));
    try {
      const result = await shell.exec("magick input.svg out.svg");
      if (maxFileBytes === 1) {
        assert.notEqual(result.exitCode, 0);
        assert.ok(result.stderr.includes("file write limit exceeded"), result.stderr);
        await assert.rejects(readFuseFile(fs, "/out.svg"), { code: "ENOENT" });
      } else {
        assert.equal(result.exitCode, 0, result.stderr);
        assert.ok(new TextDecoder().decode(await readFuseFile(fs, "/out.svg")).includes("<svg"));
      }
      assert.deepEqual(await readFuseFile(fs, "/input.svg"), input);
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}
