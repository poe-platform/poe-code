import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

// Recorded signed 16-bit MONOCHROME2 endpoints and interior samples.
const input = Buffer.from("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABESUNNAgAAAFVMBACsAAAAAgABAE9CAAACAAAAAAECAAIAVUkaADEuMi44NDAuMTAwMDguNS4xLjQuMS4xLjcAAgADAFVJHgAxLjIuODI2LjAuMS4zNjgwMDQzLjEwLjU0My4xNjECABAAVUkUADEuMi44NDAuMTAwMDguMS4yLjEAAgASAFVJHAAxLjIuODI2LjAuMS4zNjgwMDQzLjEwLjU0My4yAgATAFNIDgBQWURJQ09NIDMuMC4xIAgAFgBVSRoAMS4yLjg0MC4xMDAwOC41LjEuNC4xLjEuNwAIABgAVUkeADEuMi44MjYuMC4xLjM2ODAwNDMuMTAuNTQzLjE2MQgAYABDUwIAT1QoAAIAVVMCAAEAKAAEAENTDABNT05PQ0hST01FMiAoABAAVVMCAAMAKAARAFVTAgAHACgAAAFVUwIAEAAoAAEBVVMCABAAKAACAVVTAgAPACgAAwFVUwIAAQAoAFAQRFMEADAuMCAoAFEQRFMIADY1NTM2LjAg4H8QAE9XAAAqAAAAAIABgAAA///+f/9/AIABgAAA///+f/9/AIABgAAA///+f/9/AIABgP9/", "base64");
const samples = [0, 1, 32768, 32767, 65534, 65535, 0, 1, 32768, 32767, 65534, 65535, 0, 1, 32768, 32767, 65534, 65535, 0, 1, 65535];

for (const mode of ["file", "redirected-stdin", "sdk-stdin"]) for (const rescale of [false, true]) {
  test(`bundled ImageMagick preserves signed DICOM endpoints via ${mode}, rescale=${rescale}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
      await writeFuseFile(fs, "/input.dcm", input);
      const result = await shell.exec(
        `magick -define dcm:rescale=${rescale} dcm:${mode === "file" ? "input.dcm" : "-"} ` +
        "-set colorspace sRGB -depth 16 -endian MSB rgba:out.rgba" + (mode === "redirected-stdin" ? " < input.dcm" : ""),
        { signal: AbortSignal.timeout(8000), ...(mode === "sdk-stdin" ? { stdin: input } : {}) },
      );
      assert.deepEqual({ exitCode: result.exitCode, stderr: result.stderr }, { exitCode: 0, stderr: "" });
      assert.equal(result.stdout, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.rgba")),
        Buffer.from(samples.flatMap(sample => [sample >> 8, sample & 255, sample >> 8, sample & 255, sample >> 8, sample & 255, 255, 255])));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input.dcm")), input);
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}
