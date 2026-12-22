import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./overlay-yuv444-reference.json" with { type: "json" };

// FFmpeg 7.0.2 recordings, compacted losslessly: each entry is a constant
// Y, U or V plane of size * size bytes, with four frames at 4 fps.
for (const { size, sync, main, upper, expected } of reference) {
  it(`preserves opaque YUV444P overlay samples at ${size}x${size} with ${sync} sync`, async () => {
    const base = Buffer.concat(main.map(value => Buffer.alloc(size * size, value)));
    const patch = Buffer.concat(upper.map(value => Buffer.alloc(size * size, value)));
    const volume = Volume.fromJSON({ "/0": base, "/1": patch });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: ["-v", "error",
        "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", `${size}x${size}`, "-framerate", "4", "-i", "/0",
        "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", `${size}x${size}`, "-framerate", "4", "-i", "/1",
        "-filter_complex", `[0:v][1:v]overlay=format=yuv444:ts_sync_mode=${sync}[v]`, "-map", "[v]",
        "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.length, size * size * 3 * 4);
    assert.deepEqual(output, Buffer.concat(expected.map(value => Buffer.alloc(size * size, value))));
    assert.deepEqual(volume.readFileSync("/0"), base);
    assert.deepEqual(volume.readFileSync("/1"), patch);
  });
}
