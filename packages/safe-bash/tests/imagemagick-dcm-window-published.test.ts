import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";
import fixtures from "../../safe-bash-command-imagemagick-wasm/src/fixtures/dcm-window.json" with { type: "json" };

for (const fixture of fixtures) for (const rescale of [false, true]) {
  for (const mode of ["file", "redirected-stdin", "sdk-stdin"]) {
    test(`bundled ImageMagick ${fixture.id}, rescale=${rescale}, via ${mode}`, async () => {
      const input = Buffer.from(fixture.input, "base64");
      const fs = createMemoryFuseFileSystem();
      const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
      try {
        await writeFuseFile(fs, "/in.dcm", input);
        const result = await shell.exec(
          `magick -define dcm:rescale=${rescale} dcm:${mode === "file" ? "in.dcm" : "-"} ` +
          "-set colorspace sRGB -depth 16 -endian MSB rgba:out.rgba" +
          (mode === "redirected-stdin" ? " < in.dcm" : ""),
          { signal: AbortSignal.timeout(10000), ...(mode === "sdk-stdin" ? { stdin: input } : {}) },
        );
        assert.deepEqual({ exitCode: result.exitCode, stderr: result.stderr }, { exitCode: 0, stderr: "" });
        const output = Buffer.from(await readFuseFile(fs, "/out.rgba"));
        assert.equal(output.length, fixture.width * fixture.height * 8);
        const max = (1 << fixture.stored) - 1;
        for (const [i, code] of (rescale ? fixture.expected.window : fixture.expected.raw).entries()) {
          const gray = output.readUInt16BE(i * 8);
          assert.equal(Math.round(gray * max / 65535), code, `pixel ${i}`);
          assert.equal(output.readUInt16BE(i * 8 + 2), gray);
          assert.equal(output.readUInt16BE(i * 8 + 4), gray);
          assert.equal(output.readUInt16BE(i * 8 + 6), 65535);
        }
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.dcm")), input);
      } finally { await shell.dispose(); await fs.destroy(); }
    });
  }
}
