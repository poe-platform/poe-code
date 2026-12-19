import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./overlay-yuv-reference.json" with { type: "json" };

// FFmpeg 5.1.4 WASM recordings: four frames at 4 fps. Inputs follow
// these byte ramps; 420 is an exact upper-frame copy, while 444 chroma travels
// through overlay's default 420 format. Only the changed chroma is recorded.
for (const { size, pixelFormat, chromaHex } of reference) {
  it(`preserves native ${size}x${size} ${pixelFormat} overlay samples`, async () => {
    const frameSize = size * size * (pixelFormat === "yuv420p" ? 1.5 : 3);
    const main = Buffer.from(Array.from({ length: frameSize * 4 }, (_, i) => (42 + i * 13) % 256));
    const upper = Buffer.from(main.map(value => 255 - value));
    const volume = Volume.fromJSON({ "/in": main, "/second": upper });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: ["-v", "error", "-y",
        "-f", "rawvideo", "-pixel_format", pixelFormat, "-video_size", `${size}x${size}`, "-framerate", "4", "-i", "/in",
        "-f", "rawvideo", "-pixel_format", pixelFormat, "-video_size", `${size}x${size}`, "-framerate", "4", "-i", "/second",
        "-filter_complex", "[0:v][1:v]overlay=0:0[out]", "-map", "[out]",
        "-fps_mode", "passthrough", "-pix_fmt", pixelFormat, "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.length, frameSize * 4);
    for (let frame = 0; frame < 4; frame++) {
      const actual = output.subarray(frame * frameSize, (frame + 1) * frameSize);
      const expectedFrame = chromaHex
        ? Buffer.concat([upper.subarray(frame * frameSize, frame * frameSize + size * size), Buffer.from(chromaHex, "hex")])
        : upper.subarray(frame * frameSize, (frame + 1) * frameSize);
      assert.equal(actual[0], expectedFrame[0], `frame ${frame} first luma sample`);
      assert.deepEqual(actual, expectedFrame, `frame ${frame} native planes`);
    }
    assert.deepEqual(volume.readFileSync("/in"), main);
    assert.deepEqual(volume.readFileSync("/second"), upper);
  });
}

it("keeps the main timestamp grid when reusing opaque YUV frames", async () => {
  const frameSize = 16 * 16 * 1.5;
  const main = Buffer.alloc(frameSize * 4, 128);
  const upper = Buffer.from(Array.from({ length: frameSize * 2 }, (_, i) => (213 - i * 13) & 255));
  const volume = Volume.fromJSON({ "/main": main, "/upper": upper });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error",
      "-f", "rawvideo", "-pixel_format", "yuv420p", "-video_size", "16x16", "-framerate", "4", "-i", "/main",
      "-f", "rawvideo", "-pixel_format", "yuv420p", "-video_size", "16x16", "-framerate", "2", "-i", "/upper",
      "-filter_complex", "[0:v][1:v]overlay", "-fps_mode", "cfr", "-r", "4", "-pix_fmt", "yuv420p", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  const first = upper.subarray(0, frameSize), second = upper.subarray(frameSize);
  assert.deepEqual(volume.readFileSync("/out"), Buffer.concat([first, first, second, second]));
});
