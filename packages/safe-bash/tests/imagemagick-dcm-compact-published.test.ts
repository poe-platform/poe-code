import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

// Recorded compact 1x7 MONOCHROME2 DICOM: 16-bit words, 12 stored bits.
const input = Buffer.from("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABESUNNAgAAAFVMBACsAAAAAgABAE9CAAACAAAAAAECAAIAVUkaADEuMi44NDAuMTAwMDguNS4xLjQuMS4xLjcAAgADAFVJHgAxLjIuODI2LjAuMS4zNjgwMDQzLjEwLjU0My4xNjECABAAVUkUADEuMi44NDAuMTAwMDguMS4yLjEAAgASAFVJHAAxLjIuODI2LjAuMS4zNjgwMDQzLjEwLjU0My4yAgATAFNIDgBQWURJQ09NIDMuMC4xIAgAFgBVSRoAMS4yLjg0MC4xMDAwOC41LjEuNC4xLjEuNwAIABgAVUkeADEuMi44MjYuMC4xLjM2ODAwNDMuMTAuNTQzLjE2MQgAYABDUwIAT1QoAAIAVVMCAAEAKAAEAENTDABNT05PQ0hST01FMiAoABAAVVMCAAcAKAARAFVTAgABACgAAAFVUwIAEAAoAAEBVVMCAAwAKAACAVVTAgALACgAAwFVUwIAAAAoAFAQRFMGADIwNDguMCgAURBEUwYANDA5Ni4w4H8QAE9XAAAOAAAAAAABAAAA/wf+D/8P/w8=", "base64");

for (const mode of ["file", "redirected-stdin", "sdk-stdin"]) {
  test(`bundled ImageMagick decodes compact DICOM via ${mode}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
      await writeFuseFile(fs, "/in.dcm", input);
      const result = await shell.exec(
        `magick -define dcm:rescale=false dcm:${mode === "file" ? "in.dcm" : "-"} ` +
        "-set colorspace sRGB -depth 16 -endian MSB rgba:out.rgba" +
        (mode === "redirected-stdin" ? " < in.dcm" : ""),
        { signal: AbortSignal.timeout(8000), ...(mode === "sdk-stdin" ? { stdin: input } : {}) },
      );
      assert.deepEqual({ exitCode: result.exitCode, stderr: result.stderr }, { exitCode: 0, stderr: "" });
      const output = Buffer.from(await readFuseFile(fs, "/out.rgba"));
      assert.equal(output.length, 7 * 8);
      const expected = [0, 1, 0, 2047, 4094, 4095, 4095];
      for (const [i, code] of expected.entries()) {
        const gray = output.readUInt16BE(i * 8);
        assert.equal(Math.round(gray * 4095 / 65535), code);
        assert.equal(output.readUInt16BE(i * 8 + 2), gray);
        assert.equal(output.readUInt16BE(i * 8 + 4), gray);
        assert.equal(output.readUInt16BE(i * 8 + 6), 65535);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.dcm")), input);
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}
