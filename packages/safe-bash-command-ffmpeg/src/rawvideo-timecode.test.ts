import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseMp4, probeMp4 } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2: eight 5 fps YUV420P frames produce linked tmcd tracks
// with starting frame numbers 5 and 10 for both rawvideo and libx264 MOV output.
for (const codec of ["rawvideo", "libx264"]) {
  for (const seconds of [1, 2]) {
    it(`authors ${codec} MOV timecode from the raw input's 5 fps clock (${seconds}s)`, async () => {
      const input = Buffer.alloc(16 * 16 * 3 / 2 * 8, 128);
      const volume = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand({ limits: { maxCpuMs: 1000, maxMemoryBytes: 8 * 1024 * 1024 } }), {
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv420p", "-video_size", "16x16",
          "-framerate", "5", "-i", "/in", "-c:v", codec, "-pix_fmt", codec === "rawvideo" ? "rgb24" : "yuv420p",
          "-timecode", `00:00:0${seconds}:00`, "-bitexact", "-f", "mov", "/out"],
        command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      const bytes = volume.readFileSync("/out") as Buffer;
      const output = parseMp4(bytes);
      assert.deepEqual(probeMp4(bytes).streams.map(stream => stream.tags?.timecode),
        [`00:00:0${seconds}:0`, `00:00:0${seconds}:0`]);
      const video = output.tracks.find(track => track.type === "video")!;
      const timecode = output.tracks.find(track => track.handlerType === "tmcd")!;
      assert.equal(output.tracks.length, 2);
      assert.equal(video.samples.length, 8);
      assert.equal(video.timecodeTrackId, timecode.id);
      assert.equal(video.timescale / video.samples[0]!.duration, 5);
      assert.equal(timecode.samples.length, 1);
      assert.equal(Buffer.from(timecode.samples[0]!.data).readInt32BE(), seconds * 5);
      const description = Buffer.from(timecode.codecDescriptions[0]!.rawStsdEntryBytes!);
      assert.equal(description.readUInt32BE(24) / description.readUInt32BE(28), 5);
      assert.equal(description[32], 5);
    });
  }
}
