import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createSyntheticMp4, parseFlv, parseMp4, probeFlv, serializeFlv } from "./index.js";

it("discovers and copies native FLV MP3 packets without AAC headers", () => {
  // ffmpeg -f lavfi -i testsrc2=s=64x48:r=5:d=2 -f lavfi -i sine=f=880:r=44100:d=2
  // -c:v flv1 -threads 1 -c:a libmp3lame mp3.flv
  const source = new Uint8Array(readFileSync(new URL("./fixtures/mp3.flv", import.meta.url)));
  const options = { limits: {
    maxMemoryBytes: 8388608, maxInputBytes: source.length, maxOutputBytes: 65536, maxCpuMs: 1000
  } };
  const doc = parseFlv(source, options);
  const audio = doc.tracks.find(track => track.type === "audio")!;
  assert.ok(audio);
  assert.equal(audio.codecDescriptions[0]!.codecName, "mp3");
  assert.equal(audio.codecDescriptions[0]!.sampleRate, 44100);
  assert.equal(audio.codecDescriptions[0]!.channels, 1);
  assert.equal(audio.samples.length, 78);
  assert.ok(audio.samples.every(sample => sample.duration === 26));
  // Recorded FFprobe 5.1.4 timestamps: keep the original FLV clock, including 27ms gaps.
  const timestamps = [
    0, 26, 52, 78, 104, 131, 157, 183, 209, 235, 261, 287, 313,
    340, 366, 392, 418, 444, 470, 496, 522, 549, 575, 601, 627, 653,
    679, 705, 731, 757, 784, 810, 836, 862, 888, 914, 940, 966, 993,
    1019, 1045, 1071, 1097, 1123, 1149, 1175, 1202, 1228, 1254, 1280, 1306, 1332,
    1358, 1384, 1411, 1437, 1463, 1489, 1515, 1541, 1567, 1593, 1620, 1646, 1672,
    1698, 1724, 1750, 1776, 1802, 1829, 1855, 1881, 1907, 1933, 1959, 1985, 2011
  ];
  assert.equal(audio.timescale, 1000);
  assert.deepEqual(audio.samples.map(sample => sample.dts), timestamps);
  assert.deepEqual(audio.samples.map(sample => sample.pts), timestamps);
  const packets = probeFlv(source, { ...options, showPackets: true }).packets!
    .filter(packet => packet.codec_type === "audio");
  assert.equal(packets.length, 78);
  for (const packet of packets) {
    assert.equal(packet.duration, 26);
    assert.equal(packet.duration_time, "0.026000");
  }
  const output = serializeFlv({ ...doc, tracks: [audio] });
  assert.equal(output[24]! >>> 4, 2, "first audio tag is MP3, without a sequence header");
  const copied = parseFlv(output).tracks[0]!;
  // Removing the metadata and video tags changes the physical packet positions.
  assert.deepEqual(
    { ...copied, samples: copied.samples.map(sample => ({ ...sample, offset: undefined })) },
    { ...audio, id: 1, samples: audio.samples.map(sample => ({ ...sample, offset: undefined })) }
  );
});

for (const streams of ["both", "video", "audio"] as const) {
  it(`writes ${streams} FLV tags in decode order without changing packets`, () => {
    const source = parseMp4(createSyntheticMp4({
      width: 32, height: 32, fps: 5, frameCount: 3, includeAudio: true
    }));
    const doc = {
      ...source,
      tracks: source.tracks.filter(track => streams === "both" || track.type === streams).map(track => ({
        ...track,
        samples: track.type === "video" ? track.samples.map((sample, index) => ({
          ...sample,
          dts: sample.dts + track.timescale * 0.023,
          cts: (index === 1 ? -0.02 : 0.04) * track.timescale,
          pts: sample.dts + track.timescale * (index === 1 ? 0.003 : 0.063)
        })) : track.samples
      }))
    };
    const bytes = serializeFlv(doc);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let previous = 0;
    let packets = 0;
    const headers = new Set<number>();
    const positions = new Map<number, number[]>();
    for (let offset = 13; offset < bytes.length;) {
      const type = bytes[offset]!;
      const size = view.getUint32(offset) & 0xffffff;
      const timestamp = (view.getUint32(offset + 4) >>> 8) + bytes[offset + 7]! * 0x1000000;
      assert.ok(timestamp >= previous, `tag ${type} at ${timestamp}ms follows ${previous}ms`);
      previous = timestamp;
      const packetType = bytes[offset + 12]!;
      if (packetType === 0) headers.add(type);
      if (packetType === 1) {
        assert.ok(headers.has(type), "codec header precedes packets");
        const offsets = positions.get(type) ?? [];
        offsets.push(offset);
        positions.set(type, offsets);
        packets++;
      }
      assert.equal(view.getUint32(offset + 11 + size), 11 + size);
      offset += 15 + size;
    }
    assert.equal(packets, doc.tracks.reduce((count, track) => count + track.samples.length, 0));
    const parsed = parseFlv(bytes);
    const probe = probeFlv(bytes, { showPackets: true });
    assert.ok(probe.packets);
    for (const expected of doc.tracks) {
      const actual = parsed.tracks.find(track => track.type === expected.type)!;
      const offsets = positions.get(actual.type === "video" ? 9 : 8)!;
      assert.deepEqual(actual.samples.map(sample => sample.offset), offsets);
      assert.deepEqual(probe.packets.filter(packet => packet.codec_type === actual.type).map(packet => packet.pos), offsets.map(String));
      assert.deepEqual(actual.samples.map(sample => [...sample.data]), expected.samples.map(sample => [...sample.data]));
      assert.deepEqual(actual.samples.map(sample => sample.dts), expected.samples.map(sample => Math.round(sample.dts / expected.timescale * 1000)));
      assert.deepEqual(actual.samples.map(sample => sample.cts), expected.samples.map(sample => Math.round(sample.cts / expected.timescale * 1000)));
    }
  });
}
