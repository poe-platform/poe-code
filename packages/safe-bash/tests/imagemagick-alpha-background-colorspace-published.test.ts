import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createConvertCommand } from "../src/commands/imagemagick/index.js";

// ImageMagick 7.1.2-38 Q16-HDRI recorded samples. Gray aliases share one
// channel, so Background's blue write wins; CMYK receives RGB values and zero K.
const fixtures = [
  {
    space: "Gray", coder: "graya", colors: [37],
    miff: "aWQ9SW1hZ2VNYWdpY2sgdmVyc2lvbj0xLjAKY2xhc3M9RGlyZWN0Q2xhc3MgY29sb3JzPTAgbWF0dGU9VHJ1ZQpjb2x1bW5zPTEgcm93cz0xIGRlcHRoPTgKY29sb3JzcGFjZT1HcmF5IGNvbXByZXNzaW9uPU5vbmUKDAo6GiUA",
    colored: [128], white: [255]
  },
  {
    space: "CMYK", coder: "cmyka", colors: [37, 98, 159, 220],
    miff: "aWQ9SW1hZ2VNYWdpY2sgdmVyc2lvbj0xLjAKY2xhc3M9RGlyZWN0Q2xhc3MgY29sb3JzPTAgbWF0dGU9VHJ1ZQpjb2x1bW5zPTEgcm93cz0xIGRlcHRoPTgKY29sb3JzcGFjZT1DTVlLIGNvbXByZXNzaW9uPU5vbmUKDAo6GiVin9wA",
    colored: [32, 64, 128, 0], white: [255, 255, 255, 0]
  },
  {
    space: "sRGB", coder: "rgba", colors: [37, 98, 159],
    miff: "aWQ9SW1hZ2VNYWdpY2sgdmVyc2lvbj0xLjAKY2xhc3M9RGlyZWN0Q2xhc3MgY29sb3JzPTAgbWF0dGU9VHJ1ZQpjb2x1bW5zPTEgcm93cz0xIGRlcHRoPTgKY29sb3JzcGFjZT1zUkdCIGNvbXByZXNzaW9uPU5vbmUKDAo6GiVinwA=",
    colored: [32, 64, 128], white: [255, 255, 255]
  }
];

for (const { space, coder, colors, miff, colored, white } of fixtures) {
  for (const depth of [8, 16]) {
    test(`bundled Background preserves logical ${space} samples and alpha at ${depth} bits`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        for (const alpha of [0, 85, 255]) {
          const input = Buffer.from(miff, "base64");
          input[input.length - 1] = alpha;
          await writeFuseFile(fs, "/in.miff", input);
          for (const background of ["white", "#204080", "#20408080"]) {
            const stderr: Uint8Array[] = [];
            const result = await createConvertCommand().execute({
              command: "convert",
              args: ["/in.miff", "-background", background, "-alpha", "Background",
                "-depth", String(depth), "-endian", "MSB", "-write", `${coder}:/out`,
                "-alpha", "Deactivate", "-alpha", "Activate", "-write", `${coder}:/reactivated`,
                "-format", "%wx%h", "info:/meta"],
              fs, cwd: "/", env: {}, stdin: (async function* () {})(), signal: AbortSignal.timeout(10000),
              stdout: { async write() { assert.fail("Unexpected stdout"); } },
              stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
            });
            const label = `${background} alpha=${alpha}`;
            assert.equal(result.exitCode, 0, `${label}: ${Buffer.concat(stderr).toString()}`);
            assert.equal(Buffer.concat(stderr).toString(), "", label);
            const expected = [...(alpha === 0 ? background === "white" ? white : colored : colors), alpha];
            const bytes = depth === 8 ? expected : expected.flatMap(value => [value, value]);
            assert.deepEqual([...await readFuseFile(fs, "/out")], bytes, label);
            assert.deepEqual([...await readFuseFile(fs, "/reactivated")], bytes, `${label} reactivated`);
            assert.equal(Buffer.from(await readFuseFile(fs, "/meta")).toString(), "1x1");
            assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.miff")), input);
          }
        }
      } finally {
        await fs.destroy();
      }
    });
  }
}
