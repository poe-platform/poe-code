import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { createMagickCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled erosion preserves an omitted center without adding it to dilation", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/in.pgm", Buffer.concat([Buffer.from("P5\n3 1\n255\n"), Buffer.from([50, 200, 100])]));
    for (const [method, kernel, expected] of [
      ["Erode", "3x1:nan,nan,1", [50, 100, 100]],
      ["Erode", "3x1:nan,1,1", [50, 100, 100]],
      ["Dilate", "3x1:nan,nan,1", [50, 50, 200]],
      ["Dilate", "3x1:nan,1,1", [50, 200, 200]],
    ] as const) {
      const result = await shell.exec(`magick /in.pgm -morphology ${method} '${kernel}' -depth 16 -endian MSB rgba:-`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual([...result.stdoutBytes], expected.flatMap(value => [value, value, value, value, value, value, 255, 255]), `${method} ${kernel}`);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("bundled compound erosion retains 16-bit color and partial alpha with an omitted origin", async () => {
  const fs = createMemoryFuseFileSystem();
  // Exact RGBA16 MSB results recorded with ImageMagick 7.1.2-35 Q16-HDRI.
  const kernel = "3x2+0+1:1,nan,1 nan,1,nan";
  try {
    await writeFuseFile(fs, "/in.pam", Buffer.concat([
      Buffer.from("P7\nWIDTH 3\nHEIGHT 3\nDEPTH 4\nMAXVAL 65535\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
      Buffer.from("0000010e3f4c0000404d7f8c808d404d818ebfccc0cd808dff0bffffaab7c0cd96a3323fdce9ffff505dc8d528357f8cc8d528355a67ffff0a17aab7f0fd00006471505d3c49c0cd", "hex"),
    ]));
    for (const [methods, expected] of [
      [["Erode:2"], "0000010e3f4c0000404d7f8c808d404d818ebfccc0cd808d0000010e28350000404d323f2835404d505dbfcc28357f8c0000010e283500000a17323f28350000505d505d28357f8c"],
      [["Erode", "Erode"], "0000010e3f4c0000404d7f8c808d404d818ebfccc0cd808d0000010e28350000404d323f2835404d505dbfcc28357f8c0000010e283500000a17323f28350000505d505d28357f8c"],
      [["Open"], "0000010e3f4c0000404d323f3f4c404d505dbfcc808d7f8c0a1728353f4c00000a17323f3f4c0000505d505d28357f8c0a172835283500000a17323f28350000505d505d28357f8c"],
      [["TopHat"], "00000000000000003711573b5b850000567d7fd580af0101ff0bffffaab7c0cd96a3323fdce9ffff35b485eb1ade0000c8d528355a67ffff00000000000000003f342df2283f4141"],
      [["Dilate:2"], "ff0bffffaab7ffffff0bfffff0fdffffff0bffffdce9ffffff0bffffaab7ffffff0bfffff0fdffffff0bfffff0fdffffc8d528355a67ffffc8d5aab7f0fdffffc8d5aab7f0fdffff"],
    ] as const) {
      const stderr: Uint8Array[] = [];
      const result = await createMagickCommand().execute({
        command: "magick", args: ["/in.pam", ...methods.flatMap(method => ["-morphology", method, kernel]), "-depth", "16", "-endian", "MSB", "rgba:/out.raw"],
        fs, cwd: "/", env: {}, stdin: (async function* () {})(), signal: AbortSignal.timeout(10000),
        stdout: { async write() { assert.fail("Unexpected stdout"); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      assert.equal(Buffer.from(await readFuseFile(fs, "/out.raw")).toString("hex"), expected, methods.join(", "));
    }
  } finally {
    await fs.destroy();
  }
});
