import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseMp4 } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { authorTimecode } from "./timecode.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixtures from "./fixtures/timecode-clock.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 samples for the four encoded H.264 frames in each fixture.
const cases = [
  { rate: "25_1", samples: [["01:02:03:04", 93079], ["25:02:03:04", 2253079],
    ["-01:02:03:04", -86921], ["-00:00:01:00", 25]] },
  { rate: "30000_1001", samples: [["01:02:03:04", 111694], ["25:02:03:04", 2703694],
    ["-01:02:03:04", -104306], ["-00:00:01:00", 30], ["-00:01:00;04", 1802]] },
  { rate: "60000_1001", samples: [["01:02:03:04", 223384], ["25:02:03:04", 5407384],
    ["-01:02:03:04", -208616], ["-00:00:01:00", 60], ["-00:01:00;04", 3600]] }
] as const;

for (const { rate, samples } of cases) {
  for (const [label, frameNumber] of samples) {
    it(`authors signed-hour timecode ${label} at ${rate}`, async () => {
      const input = Buffer.from(fixtures.find(fixture => fixture.rate === rate)!.inputHex, "hex");
      const source = parseMp4(input).tracks[0]!;
      const volume = Volume.fromJSON({ "/in.mp4": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-y", "-i", "/in.mp4", "-map", "0:v", "-c", "copy", "-timecode", label, "/out.mp4"],
        command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      const output = parseMp4(volume.readFileSync("/out.mp4") as Buffer);
      const video = output.tracks.find(track => track.type === "video")!;
      const timecode = output.tracks.find(track => track.handlerType === "tmcd")!;
      assert.equal(output.tracks.length, 2);
      assert.equal(video.timecodeTrackId, timecode.id);
      assert.equal(timecode.samples.length, 1);
      assert.equal(Buffer.from(timecode.samples[0]!.data).readInt32BE(), frameNumber);
      assert.equal(Buffer.from(timecode.codecDescriptions[0]!.rawStsdEntryBytes!).readUInt32BE(20), label.includes(";") ? 1 : 0);
      assert.equal(video.samples.length, 4);
      assert.deepEqual(video.samples.map(sample => sample.data), source.samples.map(sample => sample.data));
      assert.deepEqual(volume.readFileSync("/in.mp4"), input);
    });
  }
}

it("accepts signed hours in synchronous stream copy", () => {
  const volume = Volume.fromJSON({ "/in.mp4": Buffer.from(fixtures[0]!.inputHex, "hex") });
  assert.equal(evalSyncFfmpeg(["-y", "-i", "/in.mp4", "-c", "copy", "-timecode", "-01:02:03:04", "/out.mp4"], undefined,
    path => volume.readFileSync(path) as Buffer,
    (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
  const timecode = parseMp4(volume.readFileSync("/out.mp4") as Buffer).tracks.find(track => track.handlerType === "tmcd")!;
  assert.equal(Buffer.from(timecode.samples[0]!.data).readInt32BE(), -86921);
});

it("validates signed-hour syntax and signed 32-bit sample bounds", () => {
  const { tracks } = parseMp4(Buffer.from(fixtures[0]!.inputHex, "hex"));
  for (const [label, expected] of [["+01:02:03:04", 93079], ["23860:55:45:22", 2147483647],
    ["-23861:04:14:02", -2147483648]] as const) {
    assert.equal(Buffer.from(authorTimecode(tracks, label).at(-1)!.samples[0]!.data).readInt32BE(), expected);
  }
  for (const label of ["-:00:00:00", "+:00:00:00", "--01:00:00:00", "+-01:00:00:00", "1-:00:00:00",
    "-01:-02:03:04", "-01:02:-03:04", "-01:02:03:-04", "-01:60:00:00", "-01:00:60:00",
    "-01:00:00:25", "-01:00:00;00", "23860:55:45:23", "-23861:04:14:01"]) {
    assert.throws(() => authorTimecode(tracks, label), /Invalid timecode/);
  }
});

it("truncates negative drop-frame minute groups toward zero", () => {
  for (const [rate, expected] of [["30000_1001", -104200], ["60000_1001", -208404]] as const) {
    const { tracks } = parseMp4(Buffer.from(fixtures.find(fixture => fixture.rate === rate)!.inputHex, "hex"));
    const timecode = authorTimecode(tracks, "-01:02:03;04").at(-1)!;
    assert.equal(Buffer.from(timecode.samples[0]!.data).readInt32BE(), expected);
  }
});
