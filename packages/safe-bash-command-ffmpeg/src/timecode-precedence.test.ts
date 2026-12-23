import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseMp4, probeMp4 } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 results for this encoded 25 fps H.264 fixture:
// 01:02:03:04 -> 93079 frames; 02:03:04:05 -> 184605 frames.
const input = readFileSync(new URL("./fixtures/timecode-stream-ids.mp4", import.meta.url));
const source = parseMp4(input).tracks[0]!;

for (const { name, options, expected, sync = false } of [
  {
    name: "global option before stream metadata",
    options: ["-timecode", "01:02:03:04", "-metadata:s:v:0", "timecode=02:03:04:05"],
    expected: ["01:02:03:04"]
  },
  {
    name: "global option after stream metadata",
    options: ["-metadata:s:v:0", "timecode=02:03:04:05", "-timecode", "01:02:03:04"],
    expected: ["01:02:03:04"]
  },
  {
    name: "global metadata spelling",
    options: ["-metadata", "timecode=01:02:03:04", "-metadata:s:v:0", "timecode=02:03:04:05"],
    expected: ["01:02:03:04"]
  },
  {
    name: "stream metadata alone",
    options: ["-metadata:s:v:0", "timecode=02:03:04:05"],
    expected: ["02:03:04:05"]
  },
  {
    name: "independent stream metadata",
    options: ["-metadata:s:v:0", "timecode=01:02:03:04", "-metadata:s:v:1", "timecode=02:03:04:05"],
    expected: ["01:02:03:04", "02:03:04:05"]
  },
  {
    name: "global option overrides the second stream",
    options: ["-timecode", "01:02:03:04", "-metadata:s:v:1", "timecode=02:03:04:05"],
    expected: ["01:02:03:04", "01:02:03:04"]
  },
  {
    name: "synchronous global precedence",
    options: ["-timecode", "01:02:03:04", "-metadata:s:v:0", "timecode=02:03:04:05"],
    expected: ["01:02:03:04"], sync: true
  }
]) {
  it(`authors linked timecode using ${name}`, async () => {
    const volume = Volume.fromJSON({ "/in.mp4": input });
    const args = ["-v", "error", "-y", "-i", "/in.mp4",
      ...(sync ? [] : expected.flatMap(() => ["-map", "0:v"])), "-c:v", "copy", ...options, "/out.mp4"];
    if (sync) {
      assert.equal(evalSyncFfmpeg(args, undefined,
        path => volume.readFileSync(path) as Buffer,
        (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
    } else {
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
    }
    const bytes = volume.readFileSync("/out.mp4") as Buffer;
    const output = parseMp4(bytes);
    const videos = output.tracks.filter(track => track.type === "video");
    assert.equal(videos.length, expected.length);
    assert.equal(output.tracks.length, expected.length * 2);
    for (const [index, video] of videos.entries()) {
      const timecode = output.tracks.find(track => track.id === video.timecodeTrackId)!;
      assert.equal(timecode.handlerType, "tmcd");
      assert.equal(timecode.samples.length, 1);
      assert.equal(Buffer.from(timecode.samples[0]!.data).readInt32BE(),
        expected[index] === "01:02:03:04" ? 93079 : 184605);
      assert.equal(video.timescale, source.timescale);
      // Remuxing moves packets; their bytes, clocks and flags stay unchanged.
      assert.deepEqual(video.samples.map(({ offset: _offset, ...sample }) => sample),
        source.samples.map(({ offset: _offset, ...sample }) => sample));
    }
    assert.deepEqual(probeMp4(bytes).streams.map(stream => stream.tags?.timecode), [...expected, ...expected]);
    assert.deepEqual(volume.readFileSync("/in.mp4"), input);
  });
}
