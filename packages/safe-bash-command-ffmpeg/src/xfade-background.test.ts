import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import references from "./xfade-background-reference.json" with { type: "json" };

// Complete gray outputs recorded twice from FFmpeg n7.0.2 with one filter
// thread: two prefix frames, five transition ticks, and three suffix frames.
for (const { transition, width, height, output } of references) {
  it(`${transition} matches native nested float mixing at ${width}x${height}`, async () => {
    const pixels = width * height;
    const inputs = [0, 1].map(clip => Buffer.from(Array.from({ length: pixels * 8 }, (_, i) => {
      const x = i % width, y = Math.floor(i / width) % height, frame = Math.floor(i / pixels);
      return (11 + 37 * x + 43 * y + 17 * frame + 103 * clip) % 256;
    })));
    const volume = Volume.fromJSON({ "/a": inputs[0]!, "/b": inputs[1]! });
    const options = ["-f", "rawvideo", "-framerate", "5", "-pixel_format", "gray", "-video_size", `${width}x${height}`];
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", ...options, "-i", "/a", ...options, "-i", "/b",
        "-filter_complex", `[0:v][1:v]xfade=transition=${transition}:duration=1:offset=0.4`,
        "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const actual = volume.readFileSync("/out") as Buffer;
    const expected = Buffer.from(output, "base64");
    assert.equal(actual.length, pixels * 10);
    assert.deepEqual(actual.subarray(0, pixels * 2), inputs[0]!.subarray(0, pixels * 2));
    assert.deepEqual(actual.subarray(pixels * 7), inputs[1]!.subarray(pixels * 5));
    for (let frame = 0; frame < 10; frame++) {
      assert.deepEqual(actual.subarray(frame * pixels, (frame + 1) * pixels),
        expected.subarray(frame * pixels, (frame + 1) * pixels), `frame ${frame}`);
    }
  });
}
