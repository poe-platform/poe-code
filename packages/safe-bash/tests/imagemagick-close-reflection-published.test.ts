import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled Close reflects both stages without changing Open or Smooth sequencing", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/in.pgm", Buffer.concat([Buffer.from("P5\n3 1\n255\n"), Buffer.from([50, 200, 100])]));
    for (const [method, expected] of [
      ["Open", [50, 100, 100]],
      ["Close", [100, 100, 100]],
      ["BottomHat", [50, 100, 0]],
      ["Smooth", [100, 100, 100]],
    ] as const) {
      const result = await shell.exec(`magick /in.pgm -morphology ${method} '3x1+0+0:1,nan,1' -depth 16 -endian MSB rgba:-`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual([...result.stdoutBytes], expected.flatMap(value => [value, value, value, value, value, value, 255, 255]), method);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

// Exact RGBA16 MSB recordings from ImageMagick 7.1.2-35 Q16-HDRI.
test("bundled closing handles opposite corner origins and alpha-only Difference", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/in.pam", Buffer.from("50370a574944544820330a48454947485420330a444550544820340a4d415856414c2036353533350a5455504c54595045205247425f414c5048410a454e444844520a0000010e3f4c0000404d7f8c808d404d818ebfccc0cd808dff0bffffaab7c0cd96a3323fdce9ffff505dc8d528357f8cc8d528355a67ffff0a17aab7f0fd00006471505d3c49c0cd", "hex"));
    for (const [method, kernel, channel, expected] of [
      ["Close", "3x2+0+1:1,nan,1 nan,1,nan", "", "818ebfccc0cd808d818ebfccc0cd808d818ebfccc0cd808d96a3bfccdce9c0cd818ebfccc0cd808d6471c8d53c49808dff0bfffff0fdc0cd96a3c8d5dce9c0cd6471c8d53c49c0cd"],
      ["BottomHat", "3x2+0+1:1,nan,1 nan,1,nan", "", "818ebfccc0cd808d679d99569a244040561f7f7f802a00008f627f6f6bdb0000559460187c187f72430085db283d01015a68ac7287bb3f3296a3c8d5dce9c0cd27c6807017df0000"],
      ["BottomHat", "3x2+0+1:1,nan,1 nan,1,nan", "A", "0000010e3f4c808d404d7f8c808d4040818ebfccc0cd0000ff0bffffaab7000096a3323fdce97f72505dc8d528350101c8d528355a673f320a17aab7f0fdc0cd6471505d3c490000"],
      ["BottomHat", "3x2+2+0:1,nan,1 nan,1,nan", "", "96a3bfccaab7c0cd81269d4f89ad808055945f7c7c187f7264fd655e439900002530770336893f326a5a72cab25241410000000000000000c8d5aab7f0fdc0cd78496849a8cc0000"],
      ["BottomHat", "3x2+2+0:1,nan,1 nan,1,nan", "A", "0000010e3f4cc0cd404d7f8c808d8080818ebfccc0cd7f72ff0bffffaab7000096a3323fdce93f32505dc8d528354141c8d528355a6700000a17aab7f0fdc0cd6471505d3c490000"],
    ]) {
      const result = await shell.exec(`magick /in.pam ${channel ? `-channel ${channel}` : ""} -morphology ${method} '${kernel}' -depth 16 -endian MSB rgba:/out`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), expected, `${method} ${kernel} ${channel}`);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
