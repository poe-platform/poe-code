import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { parseMp4, probeMp4, serializeMp4, sliceMp4 } from "./index.js";
import fixture from "./fixtures/aac-delayed-trim.json" with { type: "json" };

// Recorded FFmpeg/FFprobe 7.0.2 packets and edit lists; no native process runs here.
for (const row of fixture.cases) it(`copies delayed AAC within the output duration: ${row.name}`, () => {
  const input = fixture.inputs[row.input as keyof typeof fixture.inputs];
  const source = parseMp4(Buffer.from(input, "hex"));
  const selected = { ...source, tracks: row.tracks.map(index => source.tracks[index]!) };
  const copied = sliceMp4(selected, { durationSeconds: 0.25, copyAudio: true });
  const output = serializeMp4(copied);
  const parsed = parseMp4(output);
  const probe = probeMp4(output, { showPackets: true });
  assert.deepEqual(parsed.tracks.map(track => track.editList?.map(edit => [edit.segmentDuration, edit.mediaTime])), row.edits);
  assert.deepEqual(parsed.tracks.map((track, index) => {
    const packets = probe.packets!.filter(packet => packet.stream_index === index);
    return track.samples.map((sample, i) => [packets[i]!.pts, createHash("sha256").update(sample.data).digest("hex")]);
  }), row.packets);
});

for (const [durationSeconds, count] of [[0.061, 0], [0.0610625, 1], [0.125, 1], [0.1250625, 2]] as const) {
  it(`selects delayed packets strictly before ${durationSeconds} seconds`, () => {
    const source = parseMp4(Buffer.from(fixture.inputs["0.125"], "hex"));
    const copied = sliceMp4({ ...source, tracks: [source.tracks[1]!] }, { durationSeconds, copyAudio: true });
    assert.equal(copied.tracks[0]!.samples.length, count);
    assert.deepEqual(copied.tracks[0]!.samples.map(sample => sample.pts), [976, 2000].slice(0, count));
  });
}

for (const [durationSeconds, count, editDuration] of [
  [0.062, 2, 64], [0.125, 3, 128], [0.25, 5, 256], [0.4, 8, 448], [0.8, 9, 500]
] as const) {
  it(`retains undelayed AAC priming and whole packets for ${durationSeconds} seconds`, () => {
    const source = parseMp4(Buffer.from(fixture.inputs["0"], "hex"));
    const audio = source.tracks[1]!;
    const copied = sliceMp4({ ...source, tracks: [audio] }, { durationSeconds, copyAudio: true });
    assert.deepEqual(copied.tracks[0]!.samples.map(sample => sample.data), audio.samples.slice(0, count).map(sample => sample.data));
    assert.deepEqual(copied.tracks[0]!.editList?.map(edit => [edit.segmentDuration, edit.mediaTime]), [[editDuration, 1024]]);
  });
}

it("combines leading empty edits and retains only the gap remaining after a seek", () => {
  const source = parseMp4(Buffer.from(fixture.inputs["0.125"], "hex"));
  const audio = source.tracks[1]!;
  const empty = audio.editList![0]!;
  const track = { ...audio, editList: [
    { ...empty, segmentDuration: 30 }, { ...empty, segmentDuration: 31 }, audio.editList![1]!
  ] };
  const copied = sliceMp4({ ...source, tracks: [track] }, { startSeconds: 0.03, durationSeconds: 0.1, copyAudio: true });
  assert.deepEqual(copied.tracks[0]!.samples.map(sample => sample.pts), [496, 1520]);
  const output = parseMp4(serializeMp4(copied));
  assert.deepEqual(output.tracks[0]!.editList?.map(edit => [edit.segmentDuration, edit.mediaTime]), [[31, -1], [128, 0]]);
});
