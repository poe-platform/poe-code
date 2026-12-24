import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createConvertCommand } from "../src/commands/imagemagick/index.js";

// ImageMagick 7.1.2-38 Q16-HDRI reference samples, including the fractional
// conversions retained by 16-bit output. Shape derives alpha from input intensity.
const cases = [
  {
    space: "Gray", coder: "graya", input: [37, 0],
    color8: [62], color16: [0x3e0e], white: [255], mask8: 37, mask16: 0x2525
  },
  {
    space: "CMYK", coder: "cmyka", input: [37, 98, 159, 220, 0],
    color8: [238, 194, 0, 200], color16: [0xeede, 0xc332, 0, 0xc8bd],
    white: [0, 0, 0, 0], mask8: 89, mask16: 0x59c8
  },
  {
    space: "sRGB", coder: "rgba", input: [37, 98, 159, 0],
    color8: [32, 64, 128], color16: [0x2020, 0x4040, 0x8080],
    white: [255, 255, 255], mask8: 89, mask16: 0x59c8
  }
];

for (const { space, coder, input, color8, color16, white, mask8, mask16 } of cases) {
  for (const depth of [8, 16]) {
    test(`bundled Shape converts ${space} backgrounds and preserves alpha at ${depth} bits`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        for (const alpha of [0, 85, 255]) {
          const pixel = input.slice();
          pixel[pixel.length - 1] = alpha;
          const fixture = Buffer.concat([
            Buffer.from(`id=ImageMagick version=1.0\nclass=DirectClass colors=0 matte=True\ncolumns=1 rows=1 depth=8\ncolorspace=${space} compression=None\n\f\n:\x1a`),
            Buffer.from(pixel)
          ]);
          await writeFuseFile(fs, "/in.miff", fixture);
          for (const background of ["#20408080", "#204080", "white"]) {
            let stderr = "";
            const result = await createConvertCommand().execute({
              command: "convert",
              args: ["/in.miff", "-background", background, "-alpha", "Shape",
                "-depth", String(depth), "-endian", "MSB", "-write", `${coder}:/shape`,
                "-alpha", "Deactivate", "-write", `${coder}:/inactive`,
                "-alpha", "Activate", "-write", `${coder}:/active`,
                "-format", "%wx%h", "info:/meta"],
              fs, cwd: "/", env: {}, stdin: (async function* () {})(), signal: AbortSignal.timeout(10000),
              stdout: { async write() { assert.fail("Unexpected stdout"); } },
              stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
            });
            const label = `${background}, input alpha ${alpha}`;
            assert.equal(result.exitCode, 0, `${label}: ${stderr}`);
            assert.equal(stderr, "", label);
            const color = background === "white" ? white.map(value => value * (depth === 8 ? 1 : 257))
              : depth === 8 ? color8 : color16;
            const mask = depth === 8 ? mask8 : mask16;
            for (const [path, expected] of [
              ["/shape", [...color, mask]],
              ["/inactive", [...color, 2 ** depth - 1]],
              ["/active", [...color, mask]]
            ] as const) {
              const output = Buffer.from(await readFuseFile(fs, path));
              const actual = depth === 8 ? [...output]
                : Array.from({ length: output.length / 2 }, (_, i) => output.readUInt16BE(i * 2));
              assert.deepEqual(actual, expected, `${label}: ${path}`);
            }
            assert.equal(Buffer.from(await readFuseFile(fs, "/meta")).toString(), "1x1");
            assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.miff")), fixture);
          }
        }
      } finally {
        await fs.destroy();
      }
    });
  }
}

test("bundled Shape retains white HSL and Lab working samples", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const space of ["HSL", "Lab"]) {
      let stderr = "";
      const result = await createConvertCommand().execute({
        command: "convert",
        args: ["xc:#80402860", "-colorspace", space, "-background", "white", "-alpha", "Shape",
          "-channel", "R", "-separate", "+channel", "-depth", "8", "gray:/out"],
        fs, cwd: "/", env: {}, stdin: (async function* () {})(), signal: AbortSignal.timeout(10000),
        stdout: { async write() { assert.fail("Unexpected stdout"); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual([...await readFuseFile(fs, "/out")], [255], space);
    }
  } finally {
    await fs.destroy();
  }
});
