import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createConvertCommand } from "../src/commands/imagemagick/index.js";

// Independently encoded PNGs and ImageMagick 7.1.2-37 Q16-HDRI sample expectations.
const fixtures = [
  {
    name: "RGB8",
    png: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNg0IgCAACuAIOKP50zAAAAAElFTkSuQmCC",
    rgba16: [0, 10280, 23130, 9021]
  },
  {
    name: "RGBA8",
    png: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNg0IhiAAABMQCDslBiBQAAAABJRU5ErkJggg==",
    rgba16: [0, 10280, 23130, 9021]
  },
  {
    name: "RGB16",
    png: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABEAIAAADA54+dAAAAD0lEQVR4nGNgYNcwi8oHAAKPAS/p34i9AAAAAElFTkSuQmCC",
    rgba16: [7, 10294, 23151, 9035]
  },
  {
    name: "RGBA16",
    png: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABEAYAAABPhRjKAAAAEUlEQVR4nGNgYNcwi8pnYAAABO0BL8HN9NUAAAAASUVORK5CYII=",
    rgba16: [7, 10294, 23151, 9035]
  }
];

for (const { name, png, rgba16 } of fixtures) {
  for (const depth of [8, 16]) {
    it(`bundled convert preserves copied ${name} alpha through Remove at output depth ${depth}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/in.png", Buffer.from(png, "base64"));
        for (const background of ["white", "#123456", "#e1550a40", "#12345600"]) {
          const stderr: Uint8Array[] = [];
          const result = await createConvertCommand().execute({
            command: "convert",
            args: ["/in.png", "-background", background, "-alpha", "copy", "-alpha", "remove",
              "-depth", String(depth), "-endian", "MSB", "-write", "rgba:/inactive.raw",
              "-alpha", "activate", "rgba:/active.raw"],
            fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
            stdout: { async write() {} },
            stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
          });
          assert.equal(result.exitCode, 0, background + ": " + Buffer.concat(stderr).toString());
          assert.equal(Buffer.concat(stderr).toString(), "", background);
          for (const active of [false, true]) {
            const output = Buffer.from(await readFuseFile(fs, active ? "/active.raw" : "/inactive.raw"));
            const actual = depth === 8 ? Array.from(output)
              : Array.from({ length: output.length / 2 }, (_, i) => output.readUInt16BE(i * 2));
            const expected = depth === 8 ? [0, 40, 90, 35] : rgba16.slice();
            // Remove must preserve both unblended state and the latent intensity mask.
            if (!active) expected[3] = 2 ** depth - 1;
            assert.deepEqual(actual, expected, `${background} active=${active}`);
          }
        }
      } finally {
        await fs.destroy();
      }
    });
  }
}
