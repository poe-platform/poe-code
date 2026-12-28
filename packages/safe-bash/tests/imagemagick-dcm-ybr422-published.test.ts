import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";
import fixtures from "../../safe-bash-command-imagemagick-wasm/src/fixtures/dcm-ybr422.json" with { type: "json" };

for (const fixture of fixtures) for (const mode of ["file", "redirected-stdin", "sdk-stdin"]) {
  test(`bundled ImageMagick ${fixture.id} via ${mode}`, async () => {
    const input = Buffer.from(fixture.input, "base64");
    const expected = Buffer.from(fixture.rgba16, "base64");
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
      await writeFuseFile(fs, "/in.dcm", input);
      const result = await shell.exec(
        `magick dcm:${mode === "file" ? "in.dcm" : "-"} -depth 16 -endian MSB rgba:out.rgba` +
        (mode === "redirected-stdin" ? " < in.dcm" : ""),
        { signal: AbortSignal.timeout(10000), ...(mode === "sdk-stdin" ? { stdin: input } : {}) },
      );
      assert.deepEqual({ exitCode: result.exitCode, stderr: result.stderr }, { exitCode: 0, stderr: "" });
      const output = Buffer.from(await readFuseFile(fs, "/out.rgba"));
      assert.equal(output.length, expected.length);
      for (let i = 0; i < expected.length; i += 2) {
        assert.equal(Math.round(output.readUInt16BE(i) / 257), expected.readUInt16BE(i) / 257,
          `sample ${i / 2}`);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.dcm")), input);
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}
