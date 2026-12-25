import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { readOgg } from "@poe-code/audio-ast";
import { allMediaAsts, oggAst } from "./index.js";
import { decodeVorbisFrames } from "./vorbis.js";

// FFmpeg/FFprobe 7.0.2: 48 kHz mono sine, libvorbis, trimmed to 2048 samples.
const input = readFileSync(new URL("./fixtures/probe-vorbis.ogg", import.meta.url));
const sourcePackets = readOgg(input).packets;
// Repaginated copies of the same encoded packets; continuation adds zero padding.
const controls: Record<string, string> = JSON.parse(gunzipSync(readFileSync(
  new URL("./fixtures/probe-vorbis-controls.json.gz", import.meta.url))).toString());
const expected = [
  { pts: 0, dts: 0, duration: 128, duration_time: "0.002667", size: "31", pos: "3350",
    side_data_list: [{ side_data_type: "Metadata Update" }] },
  { pts: 128, dts: 128, duration: 576, duration_time: "0.012000", size: "58", pos: "3350" },
  { pts: 704, dts: 704, duration: 1024, duration_time: "0.021333", size: "65", pos: "3350" },
  { pts: 1728, dts: 1728, duration: 320, duration_time: "0.006667", size: "161", pos: "3350",
    side_data_list: [{ side_data_type: "Skip Samples", skip_samples: 0, discard_padding: 704, skip_reason: 0, discard_reason: 0 }] }
];

it("probes real Vorbis packets through the public registry, including final padding", () => {
  const result = allMediaAsts().find(plugin => plugin.id === "ogg")!.probe(input, { showPackets: true });
  assert.deepEqual(result.packets!.map(({ pts, dts, duration, duration_time, size, pos, side_data_list }) => ({
    pts, dts, duration, duration_time, size, pos, ...(side_data_list ? { side_data_list } : {})
  })), expected);
  const track = oggAst().parse(input, { decodeAudio: false }).tracks[0]!;
  assert.deepEqual(track.samples.map(sample => sample.data), sourcePackets.slice(3).map(packet => packet.data));
  assert.equal(track.decodedAudio, undefined);
  assert.deepEqual(Array.from(decodeVorbisFrames(track), frame => [frame.pts, frame.channelData[0]!.length]),
    [[128, 576], [704, 1024], [1728, 320]]);
});

it("keeps multiplexed Vorbis streams and page positions separate", () => {
  const other = sourcePackets.map(packet => ({ ...packet, serial: packet.serial + 1 }));
  const input = Buffer.from(controls.multiplexed!, "base64");
  const parsed = oggAst().parse(input, { decodeAudio: false });
  assert.equal(parsed.tracks.length, 2);
  const packets = readOgg(input).packets;
  for (const [index, track] of parsed.tracks.entries()) {
    const serial = index ? other[0]!.serial : sourcePackets[0]!.serial;
    assert.deepEqual(track.samples.map(sample => [sample.data, sample.offset]),
      packets.filter(packet => packet.serial === serial).slice(3).map(packet => [packet.data, packet.offset]));
    assert.deepEqual(track.samples.map(sample => [sample.pts, sample.duration]), expected.map(packet => [packet.pts, packet.duration]));
  }
});

it("retains the starting page of an audio packet continued across pages", () => {
  const input = Buffer.from(controls.continued!, "base64");
  const track = oggAst().parse(input, { decodeAudio: false }).tracks[0]!;
  assert.deepEqual(track.samples.map(sample => [sample.data, sample.offset]),
    readOgg(input).packets.slice(3).map(packet => [packet.data, packet.offset]));
  assert.deepEqual(track.samples.map(sample => sample.duration), [128, 576, 1024, 320]);
});

it("rejects chained Vorbis streams explicitly instead of dropping a chain", () => {
  assert.throws(() => oggAst().parse(Buffer.from(controls.chained!, "base64")), /chained Ogg Vorbis/);
});

it("copies parsed Vorbis packets back to Ogg without changing bytes or timing", () => {
  const document = oggAst().parse(input, { decodeAudio: false });
  const copied = oggAst().serialize(document, { audioCodec: "copy", serialOffset: 7 });
  const packets = readOgg(copied).packets;
  assert.ok(packets.every(packet => packet.serial === 7));
  assert.deepEqual(packets.slice(3).map(packet => packet.data), sourcePackets.slice(3).map(packet => packet.data));
  const track = oggAst().parse(copied, { decodeAudio: false }).tracks[0]!;
  assert.deepEqual(track.samples.map(sample => [sample.pts, sample.duration]), expected.map(packet => [packet.pts, packet.duration]));
});

it("keeps metadata-only probes independent of audio packet decoding", () => {
  const result = oggAst().probe(Buffer.from(controls.invalid!, "base64"));
  assert.equal(result.streams[0]!.codec_name, "vorbis");
  assert.equal(result.streams[0]!.duration, "0.042667");
  assert.equal(result.packets, undefined);
});
