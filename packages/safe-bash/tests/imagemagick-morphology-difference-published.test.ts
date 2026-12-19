import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

// Recorded ImageMagick 7.1.2-35 Q16-HDRI output, complete RGBA16 MSB bytes.
// Partial alpha must blend RGB through Difference even when output alpha is zero.
test("bundled morphology edges use Difference composition with channel masks", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/in.pam", Buffer.concat([
      Buffer.from("P7\nWIDTH 2\nHEIGHT 1\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
      Buffer.from([40, 80, 120, 64, 100, 150, 200, 192])
    ]));
    for (const [method, channel, expected] of [
      ["EdgeIn", "", "226544ca672f0000567f7e9ea6bc8080"],
      ["EdgeIn", "RGB", "226544ca672f40404036582c7022c0c0"],
      ["EdgeIn", "A", "282850507878000064649696c8c88080"],
      ["EdgeOut", "", "567f7e9ea6bc808027c73bab4f8e0000"],
      ["EdgeOut", "RGB", "44d56cf7951a404027c73bab4f8ec0c0"],
      ["EdgeOut", "A", "282850507878808064649696c8c80000"]
    ]) {
      const result = await shell.exec(`magick /in.pam ${channel ? `-channel ${channel}` : ""} -morphology ${method} Diamond:1 -depth 16 -endian MSB rgba:/out`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), expected, `${method} ${channel}`);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("bundled morphology Difference preserves opaque edge controls", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/in.pgm", Buffer.concat([Buffer.from("P5\n3 1\n255\n"), Buffer.from([50, 200, 100])]));
    for (const [method, expected] of [
      ["EdgeIn", "000000000000ffff646464646464ffff000000000000ffff"],
      ["EdgeOut", "000000000000ffff000000000000ffff000000000000ffff"]
    ]) {
      const result = await shell.exec(`magick /in.pgm -morphology ${method} '3x1+0+0:1,nan,1' -depth 16 -endian MSB rgba:/out`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), expected, method);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("bundled morphology hats preserve high-depth Difference and alpha-only masks", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/in.pam", Buffer.concat([
      Buffer.from("P7\nWIDTH 3\nHEIGHT 3\nDEPTH 4\nMAXVAL 65535\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
      Buffer.from("0000010e3f4c0000404d7f8c808d404d818ebfccc0cd808dff0bffffaab7c0cd96a3323fdce9ffff505dc8d528357f8cc8d528355a67ffff0a17aab7f0fd00006471505d3c49c0cd", "hex")
    ]));
    for (const [method, channel, expected] of [
      ["TopHat", "", "00000000000000003711573b5b850000567d7fd580af0101ff0bffffaab7c0cd96a3323fdce9ffff35b485eb1ade0000c8d528355a67ffff00000000000000003f342df2283f4141"],
      ["TopHat", "A", "0000010e3f4c0000404d7f8c808d0000818ebfccc0cd0101ff0bffffaab7c0cd96a3323fdce9ffff505dc8d528350000c8d528355a67ffff0a17aab7f0fd00006471505d3c494141"],
      ["BottomHat", "", "818ebfccc0cd808d679d99569a244040561f7f7f802a00008f627f6f6bdb0000559460187c187f72430085db283d01015a68ac7287bb3f3296a3c8d5dce9c0cd27c6807017df0000"],
      ["BottomHat", "A", "0000010e3f4c808d404d7f8c808d4040818ebfccc0cd0000ff0bffffaab7000096a3323fdce97f72505dc8d528350101c8d528355a673f320a17aab7f0fdc0cd6471505d3c490000"]
    ]) {
      const result = await shell.exec(`magick /in.pam ${channel ? `-channel ${channel}` : ""} -morphology ${method} '3x2+0+1:1,nan,1 nan,1,nan' -depth 16 -endian MSB rgba:/out`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), expected, `${method} ${channel}`);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
