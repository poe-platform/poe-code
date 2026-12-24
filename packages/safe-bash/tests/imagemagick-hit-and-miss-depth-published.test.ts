import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createMagickCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";
import { Shell } from "../src/shell/index.js";
import fixtures from "./fixtures/imagemagick-hit-and-miss-depth.json" with { type: "json" };

// Recorded ImageMagick 7.1.2-35 Q16-HDRI outputs. Explicit channels and edge
// pixels isolate sample precision from default-alpha and background semantics.
for (const fixture of fixtures) {
  for (const { method, channel, expected } of fixture.cases) {
    test(`bundled ${method} preserves ${fixture.depth}-bit ${channel} samples`, async () => {
      const fs = createMemoryFuseFileSystem();
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const input = Buffer.from(fixture.input, "hex");
      try {
        await writeFuseFile(fs, "/in.pam", input);
        const result = await createMagickCommand().execute({
          command: "magick",
          args: ["/in.pam", "-channel", channel, "-virtual-pixel", "edge",
            "-morphology", method, "3x1:0,1,0", "-depth", "16", "-endian", "MSB",
            "-write", "rgba:/out.raw", "rgba:-"],
          fs, cwd: "/", env: {}, stdin: (async function* () {})(), signal: AbortSignal.timeout(10000),
          stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
          stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
        });
        assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
        assert.equal(Buffer.concat(stderr).toString(), "");
        assert.equal(Buffer.from(await readFuseFile(fs, "/out.raw")).toString("hex"), expected);
        assert.equal(Buffer.concat(stdout).toString("hex"), expected);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.pam")), input);
      } finally {
        await fs.destroy();
      }
    });
  }
}

test("bundled HitAndMiss identity retains exact RGBA16 samples through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  const pixels = Buffer.from("30395ba08707b26e", "hex");
  try {
    await writeFuseFile(fs, "/in.pam", Buffer.concat([
      Buffer.from("P7\nWIDTH 1\nHEIGHT 1\nDEPTH 4\nMAXVAL 65535\nTUPLTYPE RGB_ALPHA\nENDHDR\n"), pixels
    ]));
    const result = await shell.exec("magick /in.pam -channel RGB -morphology HitAndMiss '1x1:1' -depth 16 -endian MSB rgba:/out.raw");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), pixels);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
