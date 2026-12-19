import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";
import { sipsCommands } from "../src/commands/sips/index.js";

// Lossless 16 × 12 JP2; the filename must not affect signature detection.
const jp2 = Buffer.from("AAAADGpQICANCocKAAAAFGZ0eXBqcDIgAAAAAGpwMiAAAAAtanAyaAAAABZpaGRyAAAADAAAABAAAwcHAAAAAAAPY29scgEAAAAAABAAAAGaanAyY/9P/1EALwAAAAAAEAAAAAwAAAAAAAAAAAAAABAAAAAMAAAAAAAAAAAAAwcBAQcBAQcBAf9SAAwAAAABAAMEBAAB/1wADUBASEhQSEhQSEhQ/2QAJQABQ3JlYXRlZCBieSBPcGVuSlBFRyB2ZXJzaW9uIDIuNS4z/5AACgAAAAABGQAB/5PfgDAEtto0kFffgDgHicyUUf9/34AwB22EtcB3z8AWfgBw+0DABLYWQA4ELRMAAuPH2gsD5AUA+EII8DNAyAXMBX/H2gsfaBwfUBgLSulhXwY98QV878/AJj7QuH2g4BTQ2BG8QsF+vwxdGt6JqE4AZKW/EsV0vGecU8faEQPkCwD4QxAvd/y7Wpg/C2Zz3AsR8d/H2g8faEwfUDATYvMtip6vC2Z6y47deRf3EfoAFIN/z8AqPtCYfaCAI5/NOiCqODEXHwnGyT9X4XOY3yOhkO/H2hED5A0A+EMhbb8yzC/WVwcWi3sZfyL3P8faER9oVB9QICQnaOhPhnOpBxaLe12ZaPlcbyL3Ux//2Q==", "base64");

for (const filename of ["image.jpeg2000", "image.bin"]) {
  test(`bundled image commands report unsupported JP2 for ${filename}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands()).use(sipsCommands());
    try {
      await writeFuseFile(fs, "/" + filename, jp2);
      for (const command of [`magick ${filename} out.png`, `sips -g pixelWidth ${filename}`]) {
        const result = await shell.exec(command);
        assert.notEqual(result.exitCode, 0);
        assert.ok(result.stderr.includes(command.startsWith("magick") ? "no decode delegate" : "unsupported image format"), result.stderr);
        assert.ok(!result.stderr.includes("WBMP"), result.stderr);
      }
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), [filename]);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
