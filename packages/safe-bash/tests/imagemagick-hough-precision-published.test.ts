import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";
import { Shell } from "../src/shell/index.js";

test("bundled Hough accumulator retains fractional votes across export depths", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  // ImageMagick 7.1.2-35 Q16-HDRI: a white vertical line at x=8 on a 17x13 canvas.
  const pixels = Buffer.alloc(17 * 13 * 8);
  for (let pixel = 0; pixel < 17 * 13; pixel++) {
    for (let channel = 0; channel < 4; channel++) {
      pixels.writeUInt16BE(channel === 3 || pixel % 17 === 8 ? 65535 : 0, (pixel * 4 + channel) * 2);
    }
  }
  try {
    await writeFuseFile(fs, "/in.pam", Buffer.concat([
      Buffer.from("P7\nWIDTH 17\nHEIGHT 13\nDEPTH 4\nMAXVAL 65535\nTUPLTYPE RGB_ALPHA\nENDHDR\n"), pixels
    ]));
    const result = await shell.exec("magick /in.pam -define hough-lines:accumulator=true -hough-lines 3x3+2 -delete 0 " +
      "-endian MSB '(' +clone -depth 16 -write rgba:/votes16 +delete ')' " +
      "'(' +clone -depth 8 -write rgba:/votes8 +delete ')' " +
      "'(' +clone -define quantum:format=floating-point -depth 32 -write rgba:/votes32 +delete ')' -format '%wx%h' info:");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "180x24");
    const votes16 = Buffer.from(await readFuseFile(fs, "/votes16"));
    const votes8 = Buffer.from(await readFuseFile(fs, "/votes8"));
    const votes32 = Buffer.from(await readFuseFile(fs, "/votes32"));
    assert.equal(votes16.length, 180 * 24 * 8);
    assert.equal(votes8.length, 180 * 24 * 4);
    assert.equal(votes32.length, 180 * 24 * 16);
    // The full 16-bit native raster, plus its unchanged 8-bit quantization.
    assert.equal(createHash("sha256").update(votes16).digest("hex"), "81a0c85d19841e431be08a9b6a4398ff16e8376e0fdef07334fe353c1ba1d892");
    assert.equal(createHash("sha256").update(votes8).digest("hex"), "6b0f0f2a0918eb6f05af23effbb1a01da5ead706d31d0d6f495bfa5ce66e78f0");
    const sample = (6 * 180 + 54) * 4;
    assert.deepEqual(Array.from({ length: 4 }, (_, channel) => votes16.readUInt16BE((sample + channel) * 2)), [5041, 5041, 5041, 65535]);
    // One vote out of thirteen survives as a fractional Q16-HDRI sample.
    const fraction = Math.fround(Math.fround(65535 / 13) / 65535);
    assert.deepEqual(Array.from({ length: 4 }, (_, channel) => votes32.readFloatBE((sample + channel) * 4)), [fraction, fraction, fraction, 1]);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
