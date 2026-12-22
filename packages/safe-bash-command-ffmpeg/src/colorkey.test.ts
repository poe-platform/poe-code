import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function run(input: Buffer, width: number, height: number, filter: string) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "unchanged" });
  const errors: Uint8Array[] = [];
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", "rgba",
      "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf", filter,
      "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
  } as never, volume);
  return { result, error: Buffer.concat(errors).toString(), output: volume.readFileSync("/out") as Buffer };
}

// Independent integer-distance model, verified against recorded FFmpeg 7.0.2 results.
for (const [width, height, count] of [[8, 6, 4], [32, 24, 4], [32, 24, 12]] as const) {
  it(`replaces alpha with hard RGB transparency (${width}x${height}/${count})`, async () => {
    const input = Buffer.alloc(width * height * count * 4);
    for (let t = 0; t < count; t++) {
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          input.set([(13 * x + 29 * y + 37 * t) % 256, (43 * x + 17 * y + 23 * t) % 256,
            (7 * x + 61 * y + 19 * t) % 256, (31 * x + 11 * y + 47 * t) % 256], ((t * height + y) * width + x) * 4);
        }
      }
    }
    const control = await run(input, width, height, "null");
    assert.equal(control.result.exitCode, 0, control.error);
    assert.deepEqual(control.output, input);
    const { result, error, output } = await run(input, width, height, "colorkey=color=black:similarity=0.5:blend=0");
    assert.equal(result.exitCode, 0, error);
    const expected = Buffer.from(input);
    for (let i = 0; i < expected.length; i += 4) {
      expected[i + 3] = 4 * (input[i]! ** 2 + input[i + 1]! ** 2 + input[i + 2]! ** 2) > 3 * 255 ** 2 ? 255 : 0;
    }
    assert.deepEqual(output, expected);
  });
}

it("accepts positional options and replaces existing alpha on either side of the cutoff", async () => {
  const input = Buffer.from([127, 127, 127, 255, 128, 128, 128, 0, 0, 0, 0, 100, 255, 255, 255, 1]);
  const { result, error, output } = await run(input, 4, 1, "colorkey=black:0.5:0");
  assert.equal(result.exitCode, 0, error);
  assert.deepEqual(output, Buffer.from([127, 127, 127, 0, 128, 128, 128, 255, 0, 0, 0, 0, 255, 255, 255, 255]));
});

it("uses the default hard black key", async () => {
  const { result, error, output } = await run(Buffer.from([0, 0, 0, 255, 255, 255, 255, 0]), 2, 1, "colorkey");
  assert.equal(result.exitCode, 0, error);
  assert.deepEqual(output, Buffer.from([0, 0, 0, 0, 255, 255, 255, 255]));
});

it("uses RGB key colors and treats an exact maximum distance as transparent", async () => {
  const red = await run(Buffer.from([255, 0, 0, 255, 0, 0, 255, 0]), 2, 1, "colorkey=red:0.5:0");
  assert.equal(red.result.exitCode, 0, red.error);
  assert.deepEqual(red.output, Buffer.from([255, 0, 0, 0, 0, 0, 255, 255]));
  const maximum = await run(Buffer.from([255, 255, 255, 255]), 1, 1, "colorkey=black:1:0");
  assert.equal(maximum.result.exitCode, 0, maximum.error);
  assert.deepEqual(maximum.output, Buffer.from([255, 255, 255, 0]));
});

for (const options of ["similarity=0", "similarity=0.001", "similarity=2", "similarity=nan", "blend=-0.5", "blend=2", "blend=nan", "unknown=1"]) {
  it(`rejects unsupported colorkey ${options} before overwriting output`, async () => {
    const { result, error, output } = await run(Buffer.alloc(4), 1, 1, `colorkey=${options}`);
    assert.equal(result.exitCode, 1);
    assert.match(error, /colorkey/);
    assert.equal(output.toString(), "unchanged");
  });
}
