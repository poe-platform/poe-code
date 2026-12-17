import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { sipsCommands } from "../../src/commands/sips/index.js";

it("reports unsupported ICC conversion without modifying files through the published sips plugin", async () => {
  const fs = createMemoryFuseFileSystem();
  const image = new TextEncoder().encode("P3\n2 1\n255\n255 0 0 0 0 255\n");
  await writeFuseFile(fs, "/in.ppm", image);
  const shell = new Shell({ fs }).use(sipsCommands());
  try {
    assert.partialDeepStrictEqual(await shell.exec("sips -m /missing.icc /in.ppm --out /out.ppm"), {
      exitCode: 1, stdout: "", stderr: "sips: unsupported color-management operation: -m\n"
    });
    assert.deepEqual(await readFuseFile(fs, "/in.ppm"), image);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["in.ppm"]);
    assert.partialDeepStrictEqual(await shell.exec("sips -g pixelWidth /in.ppm"), {
      exitCode: 0, stdout: "/in.ppm\n  pixelWidth: 2\n", stderr: ""
    });
  } finally {
    await shell.dispose();
  }
});
