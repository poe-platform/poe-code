import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { decodeImage, readImageMetadata } from "@poe-code/image-ast/portable";
import { Shell } from "../../src/shell/index.js";
import { sipsCommands } from "../../src/commands/sips/index.js";

it("writes LZW TIFF through the published sips plugin", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode("P3\n2 1\n255\n255 0 0 0 0 255\n");
  await writeFuseFile(fs, "/in.ppm", input);
  const shell = new Shell({ fs }).use(sipsCommands());
  try {
    assert.partialDeepStrictEqual(await shell.exec("sips -s format tiff -s formatOptions lzw /in.ppm --out /out.tiff"), {
      exitCode: 0, stdout: "/in.ppm\n  /out.tiff\n", stderr: ""
    });
    const output = await readFuseFile(fs, "/out.tiff");
    assert.partialDeepStrictEqual(readImageMetadata(output), { format: "tiff", width: 2, height: 1, tiffCompression: 5 });
    assert.deepEqual(decodeImage(output).data, decodeImage(input).data);
    assert.deepEqual(await readFuseFile(fs, "/in.ppm"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["in.ppm", "out.tiff"]);
  } finally {
    await shell.dispose();
  }
});
