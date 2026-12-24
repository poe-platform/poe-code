import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createConvertCommand } from "../src/commands/imagemagick/index.js";

// Independently encoded truecolor PNGs, with and without alpha. ImageMagick
// 7.1.2-37 ActivateAlphaChannel exposes zero for missing alpha; Set/On use opaque.
const fixtures = [
  {
    depth: 8,
    rgb: "iVBORw0KGgoAAAANSUhEUgAAAAYAAAABCAIAAAByq0inAAAAG0lEQVR4nGNg0IgKSJlWrX9ZM3nzyX8c/xkVAECBB3ihZnEbAAAAAElFTkSuQmCC",
    rgba: "iVBORw0KGgoAAAANSUhEUgAAAAYAAAABCAYAAAD9yd/wAAAAIklEQVR4nGNg0IhiCEiZxlitf7leM3lzw8l/HP/+Myr8BwBpbQp1cMSx5wAAAABJRU5ErkJggg==",
    samples: [0, 40, 90, 0, 80, 100, 150, 1, 123, 47, 211, 127, 41, 99, 179, 128, 201, 254, 8, 254, 255, 1, 32, 255]
  },
  {
    depth: 16,
    rgb: "iVBORw0KGgoAAAANSUhEUgAAAAYAAAABEAIAAAAiO5TkAAAALklEQVR4nGNgYNcwi8oPCE8pmra6uknf9vILTYPkws0nTl74z8Mh+/8/I7+CKQACbA7lIfO7/gAAAABJRU5ErkJggg==",
    rgba: "iVBORw0KGgoAAAANSUhEUgAAAAYAAAABEAYAAACtWQOzAAAAPElEQVR4nAExAM7/AAAHKDZabwAAUFdkcparAAF7gi890+gAAikwY3GzyIABydD/DAgd//7//wEPIDX//4RLE2RPGlPhAAAAAElFTkSuQmCC",
    samples: [7, 10294, 23151, 0, 20567, 25714, 38571, 1, 31618, 12093, 54248, 2, 10544, 25457, 46024, 32769, 51664, 65292, 2077, 65534, 65535, 271, 8245, 65535]
  }
];

for (const { depth, rgb, rgba, samples } of fixtures)
for (const outputDepth of [8, 16]) {
  it(`bundled convert activates ${depth}-bit PNG alpha at output depth ${outputDepth}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/rgb.png", Buffer.from(rgb, "base64"));
      await writeFuseFile(fs, "/rgba.png", Buffer.from(rgba, "base64"));
      for (const [input, modes, alpha] of [
        ["rgb", ["activate"], 0],
        ["rgb", ["set"], 2 ** outputDepth - 1],
        ["rgb", ["on"], 2 ** outputDepth - 1],
        ["rgba", ["activate"], undefined],
        ["rgba", ["deactivate", "activate"], undefined]
      ] as const) {
        const stderr: Uint8Array[] = [];
        const result = await createConvertCommand().execute({
          command: "convert", args: [`/${input}.png`, ...modes.flatMap(mode => ["-alpha", mode]),
            "-depth", String(outputDepth), "-endian", "MSB", "rgba:/out.raw"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
          stdout: { async write() {} },
          stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
        });
        const label = `${input}: ${modes.join(" / ")}`;
        assert.equal(result.exitCode, 0, label + ": " + Buffer.concat(stderr).toString());
        assert.equal(Buffer.concat(stderr).toString(), "", label);
        const expected = samples.map((sample, channel) => channel % 4 === 3 && alpha !== undefined ? alpha
          : Math.round(sample * (2 ** outputDepth - 1) / (2 ** depth - 1)));
        const output = Buffer.from(await readFuseFile(fs, "/out.raw"));
        const actual = outputDepth === 8 ? Array.from(output)
          : Array.from({ length: output.length / 2 }, (_, index) => output.readUInt16BE(index * 2));
        assert.deepEqual(actual, expected, label);
      }
    } finally {
      await fs.destroy();
    }
  });
}
