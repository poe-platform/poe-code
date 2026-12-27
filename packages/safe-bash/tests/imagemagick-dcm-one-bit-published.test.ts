import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

// Recorded 7x3 MONOCHROME2 DICOM with LSB-first packed pixels across row boundaries.
const input = Buffer.from("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABESUNNAgAAAFVMBACuAAAAAgABAE9CAAACAAAAAAECAAIAVUkcADEuMi44NDAuMTAwMDguNS4xLjQuMS4xLjcuMQACAAMAVUkeADEuMi44MjYuMC4xLjM2ODAwNDMuMTAuNTQzLjE2MQIAEABVSRQAMS4yLjg0MC4xMDAwOC4xLjIuMQACABIAVUkcADEuMi44MjYuMC4xLjM2ODAwNDMuMTAuNTQzLjICABMAU0gOAFBZRElDT00gMy4wLjEgCAAWAFVJHAAxLjIuODQwLjEwMDA4LjUuMS40LjEuMS43LjEACAAYAFVJHgAxLjIuODI2LjAuMS4zNjgwMDQzLjEwLjU0My4xNjEIAGAAQ1MCAE9UKAACAFVTAgABACgABABDUwwATU9OT0NIUk9NRTIgKAAIAElTAgAxICgAEABVUwIAAwAoABEAVVMCAAcAKAAAAVVTAgABACgAAQFVUwIAAQAoAAIBVVMCAAAAKAADAVVTAgAAACgAUBBEUwQAMS4wICgAURBEUwQAMi4wIOB/EABPQgAABAAAAKIoGgA=", "base64");
const samples = [0, 1, 0, 0, 0, 1, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0, 0, 1, 0, 1, 1];

for (const mode of ["file", "redirected-stdin", "sdk-stdin"]) {
  test(`bundled ImageMagick decodes one-bit DICOM via ${mode}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
      await writeFuseFile(fs, "/input.dcm", input);
      const result = await shell.exec(
        `magick -define dcm:rescale=false dcm:${mode === "file" ? "input.dcm" : "-"} ` +
        "-set colorspace sRGB -depth 8 rgba:out.rgba" + (mode === "redirected-stdin" ? " < input.dcm" : ""),
        { signal: AbortSignal.timeout(8000), ...(mode === "sdk-stdin" ? { stdin: input } : {}) },
      );
      assert.deepEqual({ exitCode: result.exitCode, stderr: result.stderr }, { exitCode: 0, stderr: "" });
      assert.equal(result.stdout, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.rgba")),
        Buffer.from(samples.flatMap(sample => [sample * 255, sample * 255, sample * 255, 255])));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input.dcm")), input);
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}
