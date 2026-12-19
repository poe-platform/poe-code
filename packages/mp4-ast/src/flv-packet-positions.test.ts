import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseFlv, probeFlv, type MediaProbePacket } from "./index.js";

for (const law of ["mulaw", "alaw"]) {
  it(`reports the G.711 ${law} tag offset without changing packet bytes or timing`, () => {
    const bytes = new Uint8Array(readFileSync(new URL(`./fixtures/g711-${law}.flv`, import.meta.url)));
    const track = parseFlv(bytes).tracks[0]!;
    assert.equal(track.codecDescriptions[0]!.codecName, `pcm_${law}`);
    assert.equal(track.codecDescriptions[0]!.sampleRate, 8000);
    assert.equal(track.codecDescriptions[0]!.channels, 1);
    assert.equal(track.samples.length, 1);
    assert.deepEqual(track.samples[0]!.data, bytes.subarray(232, 488));
    assert.deepEqual(probeFlv(bytes, { showPackets: true }).packets, [{
      codec_type: "audio", stream_index: 0,
      pts: 0, pts_time: "0.000000", dts: 0, dts_time: "0.000000",
      duration: 32, duration_time: "0.032000", size: "256", pos: "220", flags: "K__"
    }]);
    assert.equal(track.samples[0]!.offset, 220);
  });
}

for (const fixture of ["legacy", "aac-lc"]) {
  it(`retains physical tag positions and payloads in ${fixture} FLV`, () => {
    const bytes = new Uint8Array(readFileSync(new URL(`./fixtures/${fixture}.flv`, import.meta.url)));
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const doc = parseFlv(bytes, { decodeAudio: false });
    const packets = probeFlv(bytes, { showPackets: true, decodeAudio: false }).packets;
    assert.ok(packets);
    const indexes = new Map<number, number>();
    let count = 0;
    for (let offset = view.getUint32(5) + 4; offset + 11 <= bytes.length;) {
      const type = bytes[offset]!;
      const size = view.getUint32(offset) & 0xffffff;
      if (type === 8 || type === 9) {
        const aac = type === 8 && bytes[offset + 11]! >>> 4 === 10;
        if (!aac || bytes[offset + 12] === 1) {
          const stream = doc.tracks.findIndex(track => track.type === (type === 8 ? "audio" : "video"));
          const index = indexes.get(stream) ?? 0;
          const sample = doc.tracks[stream]!.samples[index]!;
          const packet: MediaProbePacket = packets.filter(candidate => candidate.stream_index === stream)[index]!;
          assert.equal(packet.pos, String(offset));
          assert.equal(sample.offset, offset);
          assert.deepEqual(sample.data, bytes.subarray(offset + 11 + (aac ? 2 : 1), offset + 11 + size));
          const timestamp = (view.getUint32(offset + 4) >>> 8) + bytes[offset + 7]! * 0x1000000;
          assert.equal(packet.pts, timestamp);
          assert.equal(packet.dts, timestamp);
          assert.equal(packet.size, String(sample.data.length));
          indexes.set(stream, index + 1);
          count++;
        }
      }
      offset += 15 + size;
    }
    assert.equal(count, packets.length);
    assert.ok(count > 1);
  });
}
