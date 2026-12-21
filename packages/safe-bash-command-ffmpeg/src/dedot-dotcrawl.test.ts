import assert from "node:assert/strict";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./fixtures/dedot-dotcrawl.json" with { type: "json" };

async function run(size: string, filter: string) {
  const input = gunzipSync(Buffer.from(reference.inputs[size as keyof typeof reference.inputs], "base64"));
  const volume = Volume.fromJSON({ "/in": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p",
      "-video_size", size, "-framerate", "4", "-i", "/in", "-vf", filter,
      "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { input, output: volume.readFileSync("/out") as Buffer };
}

// Recorded FFmpeg 7.0.2 bytes, including the first and last two temporal windows.
for (const { size, filter, expected, changed } of reference.cases) {
  it(`matches every byte of ${filter} at ${size}`, async () => {
    const { input, output } = await run(size, filter);
    assert.deepEqual(output, gunzipSync(Buffer.from(expected, "base64")));
    assert.equal(output.filter((value, index) => value !== input[index]).length, changed);
    const [width, height] = size.split("x").map(Number);
    const plane = width! * height!;
    for (let offset = 0; offset < input.length; offset += plane * 3) {
      assert.deepEqual(output.subarray(offset + plane, offset + plane * 3), input.subarray(offset + plane, offset + plane * 3));
    }
  });
}

for (const size of Object.keys(reference.inputs)) {
  for (const filter of ["null", "dedot=m=0"]) {
    it(`preserves all planes with ${filter} at ${size}`, async () => {
      const { input, output } = await run(size, filter);
      assert.deepEqual(output, input);
    });
  }
}
