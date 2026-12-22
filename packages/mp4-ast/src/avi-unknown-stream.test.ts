import assert from "node:assert/strict";
import { it } from "node:test";
import fixture from "./fixtures/avi-unknown-stream.json" with { type: "json" };
import { parseAvi, probeAvi } from "./containers/avi.js";

// Authored AVI; recorded FFmpeg 7.0.2 identifies unknown stream 0 and PCM stream 1.
const bytes = Buffer.from(fixture.inputHex, "hex");

it("retains an unknown AVI stream before PCM without shifting stream indices", () => {
  const doc = parseAvi(bytes);
  assert.deepEqual(doc.tracks.map(track => [track.id, track.type]), [[1, "unknown"], [2, "audio"]]);
  assert.equal(doc.tracks[0]!.handlerType, "zzzz");
  assert.equal(doc.tracks[0]!.codecDescriptions[0]!.codecName, "none");
  assert.equal(Buffer.concat(doc.tracks[0]!.samples.map(sample => sample.data)).toString("hex"), fixture.unknownHex);
  const audio = doc.tracks[1]!;
  assert.equal(doc.tracks.filter(track => track.type === "audio")[0], audio);
  assert.equal(audio.codecDescriptions[0]!.codecName, "pcm_s16le");
  assert.equal(Buffer.concat(audio.samples.map(sample => sample.data)).toString("hex"), fixture.audioHex);
});

it("reports the original stream indices in AVI probes and packets", () => {
  const probe = probeAvi(bytes, { showPackets: true, showFrames: true });
  assert.deepEqual(probe.streams.map(stream => [stream.index, stream.codec_type]), [[0, "unknown"], [1, "audio"]]);
  assert.deepEqual(probe.packets!.map(packet => [packet.stream_index, packet.codec_type, packet.size]),
    [[0, "unknown", "4"], [1, "audio", "16"]]);
  assert.ok(probe.frames!.every(frame => frame.stream_index === 1));
});

for (const limits of [{ maxStreams: 1 }, { maxSamplesPerTrack: 0 }, { maxCpuMs: -1 }]) {
  it(`counts retained unknown AVI streams against limits ${JSON.stringify(limits)}`, () => {
    assert.throws(() => parseAvi(bytes, { limits }), { name: "MediaLimitExceededError" });
  });
}

it("keeps an unknown stream slot even when it has no packets", () => {
  const input = Buffer.from(bytes);
  input.write("JUNK", input.indexOf("00wb"));
  const doc = parseAvi(input);
  assert.deepEqual(doc.tracks.map(track => track.type), ["unknown", "audio"]);
  assert.deepEqual(doc.tracks[0]!.samples, []);
  assert.equal(Buffer.concat(doc.tracks[1]!.samples.map(sample => sample.data)).toString("hex"), fixture.audioHex);
});
