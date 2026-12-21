import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/fftdnoiz-planes.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: hash every complete frame, count changes per plane,
// and compare disabled planes byte for byte against the original input.
for (const fixture of cases) {
  for (const profile of [...fixture.profiles, { filter: "null", hashes: [], changes: [0, 0, 0] }]) {
    it(`matches YUV444P ${fixture.width}x${fixture.height} ${profile.filter}`, async () => {
      const source = Buffer.from(fixture.input, "base64");
      const volume = Volume.fromJSON({ "/in": source });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p",
          "-video_size", `${fixture.width}x${fixture.height}`, "-framerate", "4", "-i", "/in",
          "-vf", profile.filter, "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
        command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      const output = volume.readFileSync("/out") as Buffer;
      assert.equal(output.length, source.length);
      const size = fixture.width * fixture.height, frameSize = size * 3;
      const changes = [0, 0, 0];
      for (let frame = 0; frame < 4; frame++) {
        const start = frame * frameSize;
        if (profile.hashes.length) {
          assert.equal(createHash("sha256").update(output.subarray(start, start + frameSize)).digest("hex"),
            profile.hashes[frame], `frame ${frame}`);
        }
        for (let plane = 0; plane < 3; plane++) {
          const offset = start + plane * size;
          const actual = output.subarray(offset, offset + size), original = source.subarray(offset, offset + size);
          if (profile.changes[plane] === 0) assert.deepEqual(actual, original, `frame ${frame}, plane ${plane}`);
          for (let i = 0; i < size; i++) changes[plane]! += Number(actual[i] !== original[i]);
        }
      }
      assert.deepEqual(changes, profile.changes);
    });
  }
}
