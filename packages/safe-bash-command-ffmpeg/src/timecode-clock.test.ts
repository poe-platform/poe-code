import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseMp4 } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { authorTimecode } from "./timecode.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/timecode-clock.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 stream-copy results for four encoded H.264 frames.
for (const { rate, inputHex, expected, baseline } of cases) {
  for (const videoClock of [false, true]) {
    for (const movieClock of [false, true]) {
      it(`authors ${rate} timecode with video clock=${videoClock}, movie clock=${movieClock}`, async () => {
        const input = Buffer.from(inputHex, "hex");
        const source = parseMp4(input).tracks[0]!;
        const volume = Volume.fromJSON({ "/in.mp4": input });
        const args = ["-v", "error", "-y", "-i", "/in.mp4", "-map", "0:v", "-c:v", "copy",
          "-timecode", "01:02:03:04", ...(videoClock ? ["-video_track_timescale", "1000"] : []),
          ...(movieClock ? ["-movie_timescale", "100"] : []), "/out.mp4"];
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.equal(result.exitCode, 0, stderr);
        const output = parseMp4(volume.readFileSync("/out.mp4") as Buffer);
        const video = output.tracks.find(track => track.type === "video")!;
        const timecode = output.tracks.find(track => track.handlerType === "tmcd")!;
        const timescale = videoClock ? expected.timescale : baseline.timescale;
        const duration = videoClock ? expected.duration : baseline.duration;
        assert.equal(output.timescale, movieClock ? 100 : 1000);
        assert.equal(output.tracks.length, 2);
        assert.equal(video.timecodeTrackId, timecode.id);
        assert.equal(video.timescale, timescale);
        assert.equal(timecode.timescale, timescale);
        assert.equal(timecode.duration, duration);
        assert.equal(timecode.samples.length, 1);
        assert.equal(timecode.samples[0]!.duration, duration);
        assert.equal(Buffer.from(timecode.samples[0]!.data).toString("hex"), expected.sampleHex);
        const description = Buffer.from(timecode.codecDescriptions[0]!.rawStsdEntryBytes!);
        assert.equal(description.readUInt32BE(20), expected.flags);
        assert.equal(description.readUInt32BE(24), timescale);
        assert.equal(description.readUInt32BE(28), videoClock ? expected.frameDuration : baseline.frameDuration);
        assert.equal(description[32], expected.numFrames);
        assert.deepEqual(video.samples.map(sample => sample.data), source.samples.map(sample => sample.data));
        assert.deepEqual(volume.readFileSync("/in.mp4"), input);
      });
    }
  }
}

it("uses the selected timecode clock in synchronous copy and honors suppression", () => {
  const volume = Volume.fromJSON({ "/in.mp4": Buffer.from(cases[0]!.inputHex, "hex") });
  for (const write of ["1", "0"]) {
    assert.equal(evalSyncFfmpeg(["-y", "-i", "/in.mp4", "-c:v", "copy", "-timecode", "01:02:03:04",
      "-video_track_timescale", "1000", "-write_tmcd", write, "/out.mp4"], undefined,
    path => volume.readFileSync(path) as Buffer,
    (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
    const tracks = parseMp4(volume.readFileSync("/out.mp4") as Buffer).tracks;
    assert.equal(tracks.length, write === "1" ? 2 : 1);
    if (write === "1") assert.equal(tracks[1]!.timescale, 1000);
    else assert.equal(tracks[0]!.timecodeTrackId, undefined);
  }
});

it("preserves fractional drop-frame labels when rounding the output clock", () => {
  for (const fixture of cases.slice(1)) {
    const source = parseMp4(Buffer.from(fixture.inputHex, "hex"));
    const original = authorTimecode(source.tracks, "01:02:03;04").at(-1)!;
    const selected = authorTimecode(source.tracks, "01:02:03;04", 1000).at(-1)!;
    assert.deepEqual(selected.samples[0]!.data, original.samples[0]!.data);
    const description = Buffer.from(selected.codecDescriptions[0]!.rawStsdEntryBytes!);
    assert.equal(description.readUInt32BE(20), 1);
    assert.equal(description.readUInt32BE(24), 1000);
    assert.equal(description.readUInt32BE(28), fixture.expected.frameDuration);
    assert.equal(description[32], fixture.expected.numFrames);
  }
});
