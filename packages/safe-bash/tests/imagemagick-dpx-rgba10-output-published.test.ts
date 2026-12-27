import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

for (const [endian, payload] of [
  ["MSB", "003ff7fc004643204b1900007d258af0c83841ec72315000"],
  ["LSB", "fcf73f00204346000000194bf08a257dec4138c800503172"],
]) {
  test(`bundled magick writes the final RGBA10 word (${endian})`, async () => {
    // Two rows of authored RGBA codes:
    // 0,1023,511,1 / 100,200,300,400 and 500,600,700,800 / 900,123,456,789.
    const input = Buffer.concat([
      Buffer.from("P7\nWIDTH 2\nHEIGHT 2\nDEPTH 4\nMAXVAL 65535\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
      Buffer.from("0000ffff7fdf00401906320c4b1264197d1f9625af2bc831e1371ec8721cc571", "hex"),
    ]);
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
      await writeFuseFile(fs, "/in.pam", input);
      const result = await shell.exec(`magick in.pam -set colorspace RGB -depth 10 -endian ${endian} out.dpx`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out.dpx"));
      const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
      const little = endian === "LSB";
      assert.equal(output.toString("ascii", 0, 4), little ? "XPDS" : "SDPX");
      assert.equal(view.getUint32(772, little), 2);
      assert.equal(view.getUint32(776, little), 2);
      assert.equal(view.getUint8(800), 51);
      assert.equal(view.getUint8(803), 10);
      assert.equal(view.getUint16(804, little), 1);
      assert.equal(output.subarray(view.getUint32(808, little)).toString("hex"), payload);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.pam")), input);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
