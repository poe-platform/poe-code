import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createSyntheticMp4, parseFlv, parseMp4, probeFlv, serializeFlv } from "./index.js";

it("keeps recorded FLV stream identities across streams, packets and frames", () => {
  // FFprobe 5.1.4: the MP3 tag at 320 precedes the FLV1 tag at 544.
  const bytes = readFileSync(new URL("./fixtures/mp3.flv", import.meta.url));
  const result = probeFlv(bytes, { showPackets: true, showFrames: true });
  assert.deepEqual(result.streams.map(({ index, codec_type, codec_name, time_base }) =>
    ({ index, codec_type, codec_name, time_base })), [
    { index: 0, codec_type: "audio", codec_name: "mp3", time_base: "1/1000" },
    { index: 1, codec_type: "video", codec_name: "flv1", time_base: "1/1000" }
  ]);
  assert.deepEqual(result.packets!.filter(packet => packet.codec_type === "audio").map(packet => packet.stream_index), Array(78).fill(0));
  assert.deepEqual(result.frames!.filter(frame => frame.media_type === "audio").map(frame => frame.stream_index), Array(78).fill(0));
  assert.ok(result.packets!.filter(packet => packet.codec_type === "video").every(packet => packet.stream_index === 1));
  assert.deepEqual(parseFlv(bytes).tracks.map(({ id, type }) => ({ id, type })), [
    { id: 1, type: "audio" }, { id: 2, type: "video" }
  ]);
});

for (const audioFirst of [false, true]) {
  it(`uses ${audioFirst ? "audio" : "video"} configuration tag order before media samples`, () => {
    const source = parseMp4(createSyntheticMp4({ width: 32, height: 32, fps: 5, frameCount: 2, includeAudio: true }));
    // Delay video samples so their configuration, not their first sample, determines discovery.
    const bytes = serializeFlv({ ...source, tracks: source.tracks.map(track => track.type === "audio" ? track : {
      ...track, samples: track.samples.map(sample => ({ ...sample, dts: sample.dts + track.timescale, pts: sample.pts + track.timescale }))
    }) });
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const videoEnd = 13 + 15 + (view.getUint32(13) & 0xffffff);
    const audioEnd = videoEnd + 15 + (view.getUint32(videoEnd) & 0xffffff);
    assert.equal(bytes[13], 9);
    assert.equal(bytes[videoEnd], 8);
    const input = audioFirst ? Buffer.concat([
      bytes.subarray(0, 13), bytes.subarray(videoEnd, audioEnd), bytes.subarray(13, videoEnd), bytes.subarray(audioEnd)
    ]) : bytes;
    const doc = parseFlv(input);
    assert.deepEqual(doc.tracks.map(({ id, type }) => ({ id, type })), audioFirst ? [
      { id: 1, type: "audio" }, { id: 2, type: "video" }
    ] : [{ id: 1, type: "video" }, { id: 2, type: "audio" }]);
    assert.ok(doc.tracks.find(track => track.type === "audio")!.samples[0]!.offset! <
      doc.tracks.find(track => track.type === "video")!.samples[0]!.offset!);
  });
}
