import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";
import fixtures from "./fixtures/imagemagick/disassociated-alpha.json" with { type: "json" };

// Recorded ImageMagick 7.1.2-38 Q16-HDRI bytes, including associated and
// deactivated alpha controls. Inputs contain zero, partial and opaque alpha.
for (const { space, coder, input, transparentInput, cases } of fixtures) {
  test(`bundled ImageMagick preserves disassociated ${space} raw alpha`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
      const source = Buffer.from(input, "base64");
      await writeFuseFile(fs, "/in.miff", source);
      for (const { options, depth, hex } of cases) {
        const result = await shell.exec(`magick /in.miff -background '#20408080' ${options} -depth ${depth} -endian MSB -write ${coder}:/out -format '%wx%h' info:/meta`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, "");
        assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), hex, `${options}, depth ${depth}`);
        assert.equal(Buffer.from(await readFuseFile(fs, "/meta")).toString(), "3x2");
      }
      // A raw write must preserve the stored alpha used by subsequent operators.
      const separated = await shell.exec(`magick /in.miff -alpha Disassociate -depth 8 -write ${coder}:/out -channel A -separate +channel gray:/alpha`);
      assert.equal(separated.exitCode, 0, separated.stderr);
      assert.equal(separated.stderr, "");
      assert.deepEqual([...await readFuseFile(fs, "/alpha")], [0, 85, 170, 255, 0, 85]);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.miff")), source);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });

  test(`bundled ImageMagick retains transparent ${space} alpha across backgrounds and depths`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
      await writeFuseFile(fs, "/in.miff", Buffer.from(transparentInput, "base64"));
      const colorChannels = coder === "rgba" ? 3 : coder === "graya" ? 1 : 4;
      for (const depth of [8, 16]) {
        for (const background of ["white", "#204080", "#20408080"]) {
          const result = await shell.exec(`magick /in.miff -background '${background}' -alpha Disassociate -depth ${depth} -endian MSB -write ${coder}:/out -format '%wx%h' info:/meta`);
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, "");
          assert.equal(result.stdout, "");
          assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), "ff".repeat(colorChannels * depth / 8) + "00".repeat(depth / 8), `${background}, depth ${depth}`);
          assert.equal(Buffer.from(await readFuseFile(fs, "/meta")).toString(), "1x1");
        }
      }
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
