import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

for (const [depth, compression] of [[16, "RLE"], [16, "None"], [8, "RLE"]] as const) {
  for (const [format, channels, type] of [["gray", 1, "Grayscale"], ["rgb", 3, "TrueColor"], ["rgba", 4, "TrueColorAlpha"]] as const) {
    test(`bundled magick honors ${depth}-bit ${format} SGI ${compression}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
      const width = 257, height = 2, bpc = depth / 8;
      const pixels = Buffer.alloc(width * height * channels * bpc);
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) for (let c = 0; c < channels; c++) {
        const value = (17 + y * 137 + c * 1447 + (x < 129 ? 0 : x * 71)) % (depth === 16 ? 65536 : 256);
        const index = ((y * width + x) * channels + c) * bpc;
        if (bpc === 2) pixels.writeUInt16BE(value, index);
        else pixels[index] = value;
      }
      try {
        await writeFuseFile(fs, "/input.raw", pixels);
        const encoded = await shell.exec(`magick -size ${width}x${height} -depth ${depth} -endian MSB ${format}:/input.raw -type ${type} -compress ${compression} /out.sgi`);
        assert.equal(encoded.exitCode, 0, encoded.stderr);
        assert.equal(encoded.stderr, "");
        const bytes = Buffer.from(await readFuseFile(fs, "/out.sgi"));
        assert.equal(bytes.readUInt16BE(0), 474);
        assert.equal(bytes[2], compression === "RLE" ? 1 : 0);
        assert.equal(bytes[3], bpc);
        assert.equal(bytes.readUInt16BE(10), channels);
        const decoded = await shell.exec(`magick /out.sgi -depth ${depth} -endian MSB ${format}:/output.raw`);
        assert.equal(decoded.exitCode, 0, decoded.stderr);
        assert.equal(decoded.stderr, "");
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/output.raw")), pixels);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input.raw")), pixels);
      } finally {
        await shell.dispose();
        await fs.destroy();
      }
    });
  }
}
