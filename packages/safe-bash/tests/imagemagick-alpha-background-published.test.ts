import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createConvertCommand } from "../src/commands/imagemagick/index.js";

const fixtures = [
  {
    depth: 8,
    png: "iVBORw0KGgoAAAANSUhEUgAAAAYAAAABCAYAAAD9yd/wAAAAIklEQVR4nGNg0IhiCEiZxlitf7leM3lzw8l/HP/+Myr8BwBpbQp1cMSx5wAAAABJRU5ErkJggg==",
    rgba: [0, 40, 90, 0, 80, 100, 150, 1, 123, 47, 211, 127, 41, 99, 179, 128, 201, 254, 8, 254, 255, 1, 32, 255]
  },
  {
    depth: 16,
    png: "iVBORw0KGgoAAAANSUhEUgAAAAYAAAABEAYAAACtWQOzAAAAPElEQVR4nAExAM7/AAAHKDZabwAAUFdkcparAAF7gi890+gAAikwY3GzyIABydD/DAgd//7//wEPIDX//4RLE2RPGlPhAAAAAElFTkSuQmCC",
    rgba: [7, 10294, 23151, 0, 20567, 25714, 38571, 1, 31618, 12093, 54248, 2, 10544, 25457, 46024, 32769, 51664, 65292, 2077, 65534, 65535, 271, 8245, 65535]
  }
];

for (const { depth, png, rgba } of fixtures) {
  it(`bundled convert preserves inactive alpha colors at ${depth}-bit depth`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.png", Buffer.from(png, "base64"));
      for (const [background, rgb] of [
        ["white", [255, 255, 255]],
        ["#123456", [18, 52, 86]],
        ["#12345680", [18, 52, 86]],
        ["none", [0, 0, 0]]
      ] as const) {
        for (const mode of ["active", "inactive", "reactivated"]) {
          const stderr: Uint8Array[] = [];
          const result = await createConvertCommand().execute({
            command: "convert",
            args: ["/in.png", "-background", background,
              ...(mode === "active" ? [] : ["-alpha", "deactivate"]), "-alpha", "background",
              ...(mode === "reactivated" ? ["-alpha", "activate"] : []),
              "-depth", String(depth), "-endian", "MSB", "rgba:/out.raw"],
            fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
            stdout: { async write() {} },
            stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
          });
          const label = `${background} ${mode}`;
          assert.equal(result.exitCode, 0, label + ": " + Buffer.concat(stderr).toString());
          assert.equal(Buffer.concat(stderr).toString(), "", label);
          // BackgroundAlphaChannel requires blending. Active alpha replaces only
          // fully transparent RGB; even Q16 alpha values 1 and 2 retain their colors.
          const expected = rgba.slice();
          if (mode === "active") expected.splice(0, 3, ...rgb.map(value => value * (depth === 8 ? 1 : 257)));
          if (mode === "inactive") {
            for (let i = 3; i < expected.length; i += 4) expected[i] = 2 ** depth - 1;
          }
          const output = Buffer.from(await readFuseFile(fs, "/out.raw"));
          const actual = depth === 8 ? Array.from(output)
            : Array.from({ length: output.length / 2 }, (_, i) => output.readUInt16BE(i * 2));
          assert.deepEqual(actual, expected, label);
        }
      }
    } finally {
      await fs.destroy();
    }
  });
}
