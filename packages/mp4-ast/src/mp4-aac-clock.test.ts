import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { mkvAst, parseMp4, parseMp4Boxes, serializeMp4 } from "./index.js";
import reference from "./fixtures/aac-clock.json" with { type: "json" };

const input = new Uint8Array(readFileSync(new URL("./fixtures/aac-clock.mkv", import.meta.url)));

for (const reverse of [false, true]) {
  it(`uses the AAC sample clock when copying native Matroska (${reverse ? "audio first" : "video first"})`, () => {
    const original = input.slice();
    const doc = mkvAst().parse(input, { decodeAudio: false });
    const tracks = doc.tracks.map(track => {
      assert.equal(track.timescale, 1000);
      if (track.type !== "video") return track;
      // The command's independent -video_track_timescale 12000 selection.
      return { ...track, timescale: reference.videoTimescale, duration: track.duration * 12,
        samples: track.samples.map(sample => ({ ...sample, pts: sample.pts * 12,
          dts: sample.dts * 12, cts: sample.cts * 12, duration: sample.duration * 12 })) };
    });
    if (reverse) tracks.reverse();
    let output = serializeMp4({ ...doc, tracks }, { audioCodec: "copy", videoCodec: "copy" });
    for (const directCopy of [false, true]) {
      const parsed = parseMp4(output, { decodeAudio: false });
      const boxes = parseMp4Boxes(output).find(box => box.type === "moov")!.children!.filter(box => box.type === "trak");
      for (const [index, track] of parsed.tracks.entries()) {
        const expectedClock = track.type === "audio" ? reference.audioTimescale : reference.videoTimescale;
        const mdhd = boxes[index]!.children!.find(box => box.type === "mdia")!.children!.find(box => box.type === "mdhd")!;
        assert.equal(Buffer.from(mdhd.payload).readUInt32BE(12), expectedClock);
        assert.equal(track.timescale, expectedClock);
        assert.equal(track.type, tracks[index]!.type);
        assert.deepEqual(track.samples.map(sample => sample.data), tracks[index]!.samples.map(sample => sample.data));
        const offset = (track.editList ?? []).reduce((sum, edit) => sum + (edit.mediaTime < 0
          ? edit.segmentDuration / parsed.timescale : -edit.mediaTime / track.timescale), 0);
        assert.deepEqual(track.samples.map(sample => [sample.pts / track.timescale + offset, sample.dts / track.timescale + offset]),
          tracks[index]!.samples.map(sample => [sample.pts / tracks[index]!.timescale, sample.dts / tracks[index]!.timescale]));
        if (track.type !== "audio") continue;
        assert.equal(track.codecDescriptions[0]!.sampleRate, reference.audioTimescale);
        assert.deepEqual(track.samples.map(sample => [sample.pts / track.timescale, sample.dts / track.timescale,
          sample.duration / track.timescale, createHash("sha256").update(sample.data).digest("hex")]), reference.audioPackets);
      }
      if (!directCopy) output = serializeMp4(parsed, { audioCodec: "copy", videoCodec: "copy" });
    }
    assert.deepEqual(input, original);
  });
}

it("rescales AAC edit media times while keeping movie durations and empty edits", () => {
  const doc = mkvAst().parse(input, { decodeAudio: false });
  const audio = doc.tracks.find(track => track.type === "audio")!;
  const editList = [{ segmentDuration: 125, mediaTime: -1, mediaRateInteger: 1, mediaRateFraction: 0 },
    { segmentDuration: 448, mediaTime: 128, mediaRateInteger: 1, mediaRateFraction: 0 }];
  const output = serializeMp4({ ...doc, timescale: 1000, tracks: [{ ...audio, editList }] }, { audioCodec: "copy" });
  const copied = parseMp4(output, { decodeAudio: false }).tracks[0]!;
  assert.equal(copied.timescale, 16000);
  assert.deepEqual(copied.editList, [editList[0], { ...editList[1], mediaTime: 2048 }]);
});
