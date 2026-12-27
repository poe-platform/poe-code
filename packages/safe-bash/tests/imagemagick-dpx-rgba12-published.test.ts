import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

for (const endian of ["MSB", "LSB"]) {
  test(`bundled magick honors filled RGBA12 DPX slots: ${endian}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    const codes = [0, 4095, 2047, 1, 4094, 17, 3073, 2048];
    const pixels = Buffer.alloc(codes.length * 2);
    codes.forEach((code, i) => pixels.writeUInt16BE(code, i * 2));
    const input = Buffer.concat([
      Buffer.from("P7\nWIDTH 2\nHEIGHT 1\nDEPTH 4\nMAXVAL 4095\nTUPLTYPE RGB_ALPHA\nENDHDR\n"), pixels,
    ]);
    try {
      await writeFuseFile(fs, "/in.pam", input);
      const result = await shell.exec(`magick in.pam -set colorspace RGB -depth 12 -endian ${endian} out.dpx`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.pam")), input);
      const output = Buffer.from(await readFuseFile(fs, "/out.dpx"));
      const header = new DataView(output.buffer, output.byteOffset, output.byteLength);
      const little = endian === "LSB";
      assert.equal(output.toString("ascii", 0, 4), little ? "XPDS" : "SDPX");
      assert.equal(output[800], 51);
      assert.equal(output[803], 12);
      assert.equal(header.getUint16(804, little), 1);
      assert.equal(header.getUint32(772, little), 2);
      assert.equal(header.getUint32(776, little), 1);
      const offset = header.getUint32(808, little);
      assert.equal(output.length - offset, codes.length * 2);
      for (const [i, code] of codes.entries()) {
        assert.equal(header.getUint16(offset + i * 2, little), code << 4, `sample ${i}`);
      }
      const decoded = await shell.exec("magick out.dpx -set colorspace RGB -define quantum:format=floating-point -depth 32 -endian MSB rgba:out.raw");
      assert.equal(decoded.exitCode, 0, decoded.stderr);
      assert.equal(decoded.stderr, "");
      const actual = Buffer.from(await readFuseFile(fs, "/out.raw"));
      assert.equal(actual.length, codes.length * 4);
      for (const [i, code] of codes.entries()) {
        assert.ok(Math.abs(actual.readFloatBE(i * 4) - code / 4095) <= 1 / 65535, `sample ${i}`);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.dpx")), output);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
