import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// PyAV 19.1.0 / libswscale 10.5.100 recordings, independently checked against
// gray8-to-RGB16 level scaling. FFmpeg 7.0.2 incorrectly colors black green.
const ramp = "000000000101020f3f7f80c0fefeffff";
const rampFloat = "000000000000000000000000000000008000803b8000803b8000003cf000703dfc007c3efe00fe3e8000003fc000403ffe007e3ffe007e3fff007f3fff007f3f";

async function run(format: string, size: number, pattern: string, maxOutputBytes = size * size * 32, inputFormat = "gray") {
  const row = Buffer.from(pattern, "hex");
  const second = Buffer.concat([row.subarray(3), row.subarray(0, 3)]);
  const input = Buffer.concat([row, second].map(bytes => Buffer.concat(Array.from({ length: size * size / row.length }, () => bytes))));
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxOutputBytes } }), {
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", inputFormat,
      "-video_size", `${size}x${size}`, "-framerate", "4", "-i", "/in", "-vf", "null",
      "-fps_mode", "passthrough", "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

for (const [format, channels] of [["gbrpf32le", 3], ["gbrapf32le", 4]] as const) {
  for (const size of [8, 16]) {
    for (const [name, pattern, hex] of [["high", "ff".repeat(16), "ff007f3f".repeat(16)], ["ramp", ramp, rampFloat]] as const) {
      it(`retains native gray levels in every ${format} plane: ${size}x${size} ${name}`, async () => {
        const planeBytes = size * size * 4;
        const result = await run(format, size, pattern, planeBytes * channels * 2);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.output.length, planeBytes * channels * 2);
        const first = Buffer.from(hex, "hex");
        const second = Buffer.concat([first.subarray(12), first.subarray(0, 12)]);
        for (const [frame, row] of [first, second].entries()) {
          const expected = Buffer.concat(Array.from({ length: size * size / 16 }, () => row));
          for (let channel = 0; channel < 3; channel++) {
            const offset = (frame * channels + channel) * planeBytes;
            assert.deepEqual(result.output.subarray(offset, offset + planeBytes), expected, `frame ${frame}, channel ${channel}`);
          }
          if (channels === 4) {
            const offset = (frame * channels + 3) * planeBytes;
            assert.equal(result.output.subarray(offset, offset + planeBytes).toString("hex"), "0000803f".repeat(size * size));
          }
        }
      });
    }
  }

  it(`bounds cumulative gray-to-${format} output before replacing the destination`, async () => {
    const result = await run(format, 8, ramp, 8 * 8 * channels * 4 * 2 - 1);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /maxOutputBytes/);
    assert.equal(result.output.toString(), "KEEP");
  });
}

it("uses native levels for the gray8 input alias", async () => {
  const result = await run("gbrpf32le", 8, ramp, undefined, "gray8");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.output.subarray(0, 64).toString("hex"), rampFloat);
});
