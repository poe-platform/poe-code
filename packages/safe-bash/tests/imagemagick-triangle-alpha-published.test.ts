import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled Triangle enlargement preserves colors beneath alpha that exports as zero", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/in.miff", Buffer.from(
      "aWQ9SW1hZ2VNYWdpY2sgdmVyc2lvbj0xLjAKY2xhc3M9RGlyZWN0Q2xhc3MgY29sb3JzPTAgbWF0dGU9VHJ1ZQpjb2x1bW5zPTMgcm93cz0yIGRlcHRoPTgKY29sb3JzcGFjZT1zUkdCIGNvbXByZXNzaW9uPU5vbmUKDAo6GgA9egAlYp9VSofEqm+s6f+U0Q4AufYzVQ==", "base64"));
    for (const alphaOff of [false, true]) {
      const result = await shell.exec(`convert /in.miff -filter Triangle -resize '11x7!' ${alphaOff ? "-alpha off" : ""} -depth 8 -write rgba:/out -format '%wx%h' info:`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "11x7");
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, 11 * 7 * 4);
      // ImageMagick 7.1.2-38 Q16-HDRI reference samples.
      for (const y of [5, 6]) {
        const offset = (y * 11 + 5) * 4;
        assert.deepEqual([...output.subarray(offset, offset + 4)], [62, 82, 17, alphaOff ? 255 : 0]);
      }
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("bundled explicit Triangle filters near-zero alpha even when dimensions stay unchanged", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  const pixels = Buffer.from(Array.from({ length: 6 * 4 }, (_, i) => {
    const x = i % 6, y = Math.floor(i / 6);
    return [(47 * x + 19 * y) % 256, (13 * x + 71 * y) % 256, (97 * x + 29 * y) % 256, [255, 128, 0, 64][(x + y) % 4]!];
  }).flat());
  // Complete RGBA8 output agreed by ImageMagick 7.1.2-35 and 7.1.2-38 Q16-HDRI.
  const expected = Buffer.from("000000ff2f0d6180632c49008d272340bc3484ffeb41e58013471d804e5796007161df40a06e40ffcf7ba1800434080039836300559b9b4084a8fcffb3b55d80466a460011cf1f4039d5574068e2b8ff97ef19807b056e00f509db4024163cff", "hex");
  try {
    await writeFuseFile(fs, "/in.pam", Buffer.concat([
      Buffer.from("P7\nWIDTH 6\nHEIGHT 4\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"), pixels
    ]));
    for (const geometry of ["12x12>", "3x3<", "6x4!", "100%"]) {
      const result = await shell.exec(`magick /in.pam -filter Triangle -resize '${geometry}' -depth 8 -write rgba:/out -alpha off rgba:/opaque`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected, geometry);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/opaque")), expected.map((value, i) => i % 4 === 3 ? 255 : value), geometry);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
