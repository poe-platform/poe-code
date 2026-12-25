import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { annexBToAvcc, hlsAst, parseMpegTs, parseMp4, probeMpegTs, probeMp4, serializeMp4 } from "./index.js";
import type { MediaProbeResult } from "./types.js";
import fixture from "./fixtures/h264-annexb-packets.json" with { type: "json" };

const segments = fixture.segments.map(segment => Buffer.from(segment.base64, "base64"));
const expected = fixture.segments.flatMap(segment => segment.packets);
const playlist = new TextEncoder().encode([
  "#EXTM3U", "#EXT-X-TARGETDURATION:1",
  ...segments.flatMap((_, index) => ["#EXTINF:0.2,", `${index}.ts`]), "#EXT-X-ENDLIST", ""
].join("\n"));
const resolveResource = (uri: string) => segments[Number(uri.split(".")[0])]!;

function packetRecords(probe: MediaProbeResult) {
  return probe.packets!.map(packet => {
    const data = probe.packetData?.get(`${packet.stream_index}:${packet.dataOffset ?? packet.pos}:${packet.size}`);
    assert.ok(data, "original demux packet bytes must be available for data and hash output");
    assert.equal(data.length, Number(packet.size));
    return { size: packet.size, data_hash: `SHA256:${createHash("sha256").update(data).digest("hex")}` };
  });
}

it("probes original Annex B packet lengths and payloads from MPEG-TS", () => {
  for (const [index, bytes] of segments.entries()) {
    assert.equal(createHash("sha256").update(bytes).digest("hex"), fixture.segments[index]!.sha256);
    const probe = probeMpegTs(bytes, { showPackets: true, showFrames: true });
    assert.deepEqual(probe.packets!.map(packet => packet.size), fixture.segments[index]!.packets.map(packet => packet.size));
    assert.deepEqual(packetRecords(probe), fixture.segments[index]!.packets);
    assert.deepEqual(probe.frames!.map(frame => frame.pkt_size), fixture.segments[index]!.packets.map(packet => packet.size));
  }
});

it("retains original packet bytes across local HLS segment concatenation", () => {
  const probe = hlsAst().probe(playlist, { resolveResource, showPackets: true });
  assert.deepEqual(probe.packets!.map(packet => packet.size), expected.map(packet => packet.size));
  assert.deepEqual(packetRecords(probe), expected);
});

it("keeps distinct HLS payloads when segment packet positions and sizes repeat", () => {
  const changed = Uint8Array.from(segments[2]!);
  // Both segments end in an 18-byte non-key packet at the same local offset.
  // Use another recorded PES packet to keep valid Annex B bytes and framing.
  changed.set(segments[0]!.subarray(-188), changed.length - 188);
  const playlist = new TextEncoder().encode([
    "#EXTM3U", "#EXT-X-TARGETDURATION:1", "#EXTINF:0.2,", "first.ts",
    "#EXTINF:0.2,", "second.ts", "#EXT-X-ENDLIST", ""
  ].join("\n"));
  const probe = hlsAst().probe(playlist, {
    showPackets: true, resolveResource: uri => uri === "first.ts" ? segments[2]! : changed
  });
  assert.equal(probe.packets![1]!.pos, probe.packets![3]!.pos);
  assert.deepEqual(packetRecords(probe), [
    ...fixture.segments[2]!.packets, fixture.segments[2]!.packets[0], fixture.segments[0]!.packets[1]
  ]);
});

it("keeps AVCC samples for decoding and MP4 remuxing", () => {
  const doc = parseMpegTs(segments[0]!);
  const samples = doc.tracks[0]!.samples;
  assert.deepEqual(samples.map(sample => sample.size), [1075, 12]);
  const probe = probeMpegTs(segments[0]!, { showPackets: true });
  for (const [index, packet] of probe.packets!.entries()) {
    const original = probe.packetData?.get(`${packet.stream_index}:${packet.dataOffset ?? packet.pos}:${packet.size}`);
    assert.ok(original);
    const converted = annexBToAvcc(original);
    assert.deepEqual(converted.avccData, samples[index]!.data);
    if (index === 0) {
      assert.equal(converted.sps.length, 1);
      assert.equal(converted.pps.length, 1);
    }
    assert.deepEqual(Array.from(original.subarray(0, 6)), [0, 0, 0, 1, 9, 240]);
  }
  const bytes = serializeMp4(doc);
  const remuxed = parseMp4(bytes, { decodeFrames: false, decodeAudio: false });
  assert.deepEqual(remuxed.tracks[0]!.samples.map(sample => sample.data), samples.map(sample => sample.data));
  assert.deepEqual(probeMp4(bytes, { showPackets: true }).packets!.map(packet => packet.size), ["1075", "12"]);
});
