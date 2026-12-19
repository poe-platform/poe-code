import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 5.1.4: these mismatches exit 1; automatic and matching
// decoders produce one 16x16 RGB frame. The input has no filename extension.
const cases = [
  {
    decoder: "png", mismatch: "bmp",
    hex: "89504e470d0a1a0a0000000d4948445200000010000000100802000000909168360000000970485973000000000000000100847917730000004649444154789c6360606050505070707048484868686858b060c1810307f0083210af1422c840bc52882003f14a2182a4790028c840920780820c2479801c578d06ebe0085600837c1dd05b9f99750000000049454e44ae426082"
  },
  {
    decoder: "mjpeg", mismatch: "png",
    hex: "ffd8fffe00104c61766335392e33372e31303000ffdb0043000804040404040505050505050606060606060606060606060607070708080807070706060707080808080909090808080809090a0a0a0c0c0b0b0e0e0e111114ffc4004a000100000000000000000000000000000000010100000000000000000000000000000000100100000000000000000000000000000000110100000000000000000000000000000000ffc00011080010001003011200021200031200ffda000c03010002110311003f00000000ffd9"
  }
];

for (const { decoder, mismatch, hex } of cases) {
  test(`bundled FFmpeg honors ${decoder} input decoder selection independently of output encoding`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    try {
      await writeFuseFile(fs, "/in", Buffer.from(hex, "hex"));
      const output = "-frames:v 1 -pix_fmt rgb24 -f rawvideo /out";
      const automatic = await shell.exec(`ffmpeg -v error -y -i /in ${output}`);
      assert.equal(automatic.exitCode, 0, automatic.stderr);
      const pixels = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(pixels.length, 16 * 16 * 3);

      const matching = await shell.exec(`ffmpeg -v error -y -c:v ${decoder} -i /in ${output}`);
      assert.equal(matching.exitCode, 0, matching.stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), pixels);

      const rejected = await shell.exec(`ffmpeg -v error -y -c:v ${mismatch} -i /in ${output}`);
      assert.notEqual(rejected.exitCode, 0, rejected.stderr);
      assert.ok(rejected.stderr.length > 0);

      // Command substitution must retain the decoder failure too.
      const substitution = await shell.exec(`result=$(ffmpeg -v error -y -c:v ${mismatch} -i /in ${output})`);
      assert.notEqual(substitution.exitCode, 0, substitution.stderr);

      const encoded = await shell.exec(`ffmpeg -v error -y -c:v ${decoder} -i /in -frames:v 1 -c:v bmp /out.bmp`);
      assert.equal(encoded.exitCode, 0, encoded.stderr);
      assert.equal(Buffer.from(await readFuseFile(fs, "/out.bmp")).subarray(0, 2).toString(), "BM");
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
