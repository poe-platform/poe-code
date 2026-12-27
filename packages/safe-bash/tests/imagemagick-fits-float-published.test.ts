import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

for (const depth of [32, 64]) {
  test(`bundled magick preserves floating-point FITS ${depth}-bit samples`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    const input = Buffer.concat([Buffer.from("P5\n2 1\n255\n"), Buffer.from([0, 255])]);
    try {
      await writeFuseFile(fs, "/in.pgm", input);
      assert.partialDeepStrictEqual(await shell.exec(`magick in.pgm -depth ${depth} -define quantum:format=floating-point out.fits`),
        { exitCode: 0, stdout: "", stderr: "" });
      const fits = Buffer.from(await readFuseFile(fs, "/out.fits"));
      const cards = new Map<string, number>();
      for (let offset = 0; offset < 2880; offset += 80) {
        cards.set(fits.toString("ascii", offset, offset + 8).trim(), Number(fits.toString("ascii", offset + 10, offset + 80).trim()));
      }
      for (const [key, value] of Object.entries({ BITPIX: -depth, BSCALE: 1, BZERO: 0, DATAMIN: 0, DATAMAX: 1 })) {
        assert.equal(cards.get(key), value, key);
      }
      assert.deepEqual([0, 1].map(i => depth === 32 ? fits.readFloatBE(2880 + i * 4) : fits.readDoubleBE(2880 + i * 8)), [0, 1]);
      assert.partialDeepStrictEqual(await shell.exec("magick out.fits -define quantum:format=floating-point -depth 32 -endian MSB gray:out.raw"),
        { exitCode: 0, stdout: "", stderr: "" });
      const raw = Buffer.from(await readFuseFile(fs, "/out.raw"));
      assert.equal(raw.length, 8);
      assert.deepEqual([raw.readFloatBE(0), raw.readFloatBE(4)], [0, 1]);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.pgm")), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
