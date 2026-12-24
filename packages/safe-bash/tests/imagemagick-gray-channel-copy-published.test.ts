import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createConvertCommand } from "../src/commands/imagemagick/index.js";

// ImageMagick 7.1.2-38 Q16-HDRI: RGB aliases address the same logical Gray sample.
for (const depth of [8, 16]) {
  test(`bundled channel-fx copies alpha into Gray aliases at ${depth} bits`, async () => {
    const fs = createMemoryFuseFileSystem();
    const gray = depth === 8 ? 37 : 9511;
    const alphas = [0, depth === 8 ? 85 : 21847, 2 ** depth - 1];
    const samples = alphas.flatMap(alpha => [gray, alpha]);
    const pixels = Buffer.alloc(samples.length * depth / 8);
    samples.forEach((sample, index) => {
      if (depth === 8) pixels[index] = sample;
      else pixels.writeUInt16BE(sample, index * 2);
    });
    const header = Buffer.from(`id=ImageMagick version=1.0\nclass=DirectClass colors=0 matte=True\ncolumns=3 rows=1 depth=${depth}\ncolorspace=Gray compression=None\n\f\n:\x1a`);
    const input = Buffer.concat([header, pixels]);
    try {
      await writeFuseFile(fs, "/in.miff", input);
      for (const expression of ["alpha=>red", "alpha=>green", "alpha=>blue", "red=>red"]) {
        const stderr: Uint8Array[] = [];
        const result = await createConvertCommand().execute({
          command: "convert",
          args: ["/in.miff", "-channel-fx", expression, "-depth", String(depth), "-endian", "MSB",
            "-write", "graya:/out", "-format", "%wx%h", "info:/meta"],
          fs, cwd: "/", env: {}, stdin: (async function* () {})(), signal: AbortSignal.timeout(10000),
          stdout: { async write() { assert.fail("Unexpected stdout"); } },
          stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
        });
        assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
        assert.equal(Buffer.concat(stderr).toString(), "");
        const output = Buffer.from(await readFuseFile(fs, "/out"));
        const actual = depth === 8 ? [...output]
          : Array.from({ length: output.length / 2 }, (_, index) => output.readUInt16BE(index * 2));
        assert.deepEqual(actual, expression === "red=>red" ? samples : alphas.flatMap(alpha => [alpha, alpha]), expression);
        assert.equal(Buffer.from(await readFuseFile(fs, "/meta")).toString(), "3x1");
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.miff")), input);
    } finally {
      await fs.destroy();
    }
  });
}

test("bundled channel-fx keeps RGB and CMYK color channels independent", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [space, coder, samples, expected] of [
      ["sRGB", "rgba", [32, 64, 128, 192], [32, 192, 128, 192]],
      ["CMYK", "cmyka", [10, 20, 30, 40, 85], [10, 85, 30, 40, 85]],
    ] as const) {
      const header = Buffer.from(`id=ImageMagick version=1.0\nclass=DirectClass colors=0 matte=True\ncolumns=1 rows=1 depth=8\ncolorspace=${space} compression=None\n\f\n:\x1a`);
      await writeFuseFile(fs, "/in.miff", Buffer.concat([header, Buffer.from(samples)]));
      const stderr: Uint8Array[] = [];
      const result = await createConvertCommand().execute({
        command: "convert",
        args: ["/in.miff", "-channel-fx", "alpha=>green", "-depth", "8", `${coder}:/out`],
        fs, cwd: "/", env: {}, stdin: (async function* () {})(), signal: AbortSignal.timeout(10000),
        stdout: { async write() { assert.fail("Unexpected stdout"); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      assert.deepEqual([...await readFuseFile(fs, "/out")], expected, space);
    }
  } finally {
    await fs.destroy();
  }
});
