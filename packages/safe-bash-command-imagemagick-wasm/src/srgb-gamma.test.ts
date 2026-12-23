import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createMagickCommand, preloadImageMagickWasm } from "./index.js";
import fixtures from "./fixtures/srgb-gamma.json" with { type: "json" };

before(() => preloadImageMagickWasm(new URL("../dist/runtime/", import.meta.url)));

// ImageMagick 7.1.2-35 Q16-HDRI recordings: sRGB declares 0.45455;
// an otherwise identical untagged PNG uses 1/2.2 as its working gamma.
for (const fixture of fixtures) {
  test(`ImageMagick preserves sRGB working gamma at depth ${fixture.depth}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const tagged = Buffer.from(fixture.png, "hex");
      for (const srgb of [true, false]) {
        // Remove only the sRGB chunk, retaining identical IHDR and IDAT bytes.
        const input = srgb ? tagged : Buffer.concat([tagged.subarray(0, 33), tagged.subarray(46)]);
        await writeFuseFile(fs, "/in.png", input);
        for (const strip of [false, true]) {
          for (const multiply of [false, true]) {
            let stdout = "", stderr = "";
            const result = await createMagickCommand().execute({
              command: "magick", args: ["/in.png", ...(strip ? ["-strip"] : []),
                ...(multiply ? ["-gamma", "2"] : []), "-depth", String(fixture.depth), "-endian", "MSB",
                "-define", "png:color-type=6", "-write", "/out.png", "-write", "RGBA:/out.raw",
                "-format", "%[colorspace]|%[gamma]|%w,%h;", "info:"],
              fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
              stdin: (async function* () {})(),
              stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
              stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
            });
            assert.equal(result.exitCode, 0, stderr);
            assert.equal(stderr, "");
            const gamma = srgb ? multiply ? "0.9091" : "0.45455" : multiply ? "0.909091" : "0.454545";
            assert.equal(stdout, `sRGB|${gamma}|5,3;`, `sRGB=${srgb}, strip=${strip}, multiply=${multiply}`);
            assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")),
              Buffer.from(multiply ? fixture.gammaPixels : fixture.pixels, "hex"));
            const png = Buffer.from(await readFuseFile(fs, "/out.png"));
            let outputGamma: number | undefined;
            for (let offset = 8; offset + 12 <= png.length; offset += png.readUInt32BE(offset) + 12) {
              if (png.toString("ascii", offset + 4, offset + 8) === "gAMA") outputGamma = png.readUInt32BE(offset + 8);
            }
            if (strip) assert.equal(outputGamma, undefined);
            else if (multiply) assert.equal(outputGamma, srgb ? 90910 : 90909);
            assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.png")), input);
          }
        }
      }
    } finally { await fs.destroy(); }
  });
}

test("an explicit PNG gamma takes precedence on either side of sRGB", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const png = Buffer.from(fixtures[0]!.png, "hex");
    const gamma = Buffer.from("0000000467414d410000ea6062061a73", "hex");
    for (const offset of [33, 46]) {
      await writeFuseFile(fs, "/in.png", Buffer.concat([png.subarray(0, offset), gamma, png.subarray(offset)]));
      let stdout = "", stderr = "";
      const result = await createMagickCommand().execute({
        command: "magick", args: ["/in.png", "-gamma", "2", "-format", "%[gamma]", "info:"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.equal(stdout, "1.2");
    }
  } finally { await fs.destroy(); }
});
