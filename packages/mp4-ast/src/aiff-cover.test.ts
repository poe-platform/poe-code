import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { aiffAst, parseAiff } from "./containers/aiff.js";

const input = readFileSync(new URL("./fixtures/aiff-jpeg-cover.aiff", import.meta.url));
for (const afterSound of [false, true]) {
  const bytes = afterSound
    ? Buffer.concat([input.subarray(0, 38), input.subarray(374), input.subarray(38, 374)]) : input;
  it(`retains AIFF cover packets and audio order, ID3 after SSND=${afterSound}`, () => {
    const probe = aiffAst().probe(bytes, { showPackets: true, showFrames: true });
    assert.deepEqual(probe.streams.map(stream => [stream.index, stream.codec_name]), [[0, "pcm_s16be"], [1, "mjpeg"]]);
    const picture = probe.streams[1]!;
    assert.equal(picture.width, 16);
    assert.equal(picture.height, 8);
    assert.equal(picture.disposition!.attached_pic, 1);
    assert.deepEqual(picture.tags, { title: "Front", comment: "Cover (front)" });
    assert.equal(probe.format.tags!.title, "Morning");
    const packets = probe.packets!.filter(packet => packet.stream_index === 1);
    assert.equal(packets.length, 1);
    assert.equal(packets[0]!.size, "270");
    assert.equal(packets[0]!.flags, "K__");
    assert.deepEqual(probe.packetData!.get(`${packets[0]!.pos}:270`), input.subarray(103, 373));
    assert.equal(probe.packetData!.get(`${probe.packets![0]!.pos}:${probe.packets![0]!.size}`)!.length, 200);
    assert.deepEqual(probe.frames!.filter(frame => frame.stream_index === 1).map(frame => [frame.width, frame.height]), [[16, 8]]);
  });
}

it("keeps text-only AIFF ID3 tags without creating a video stream", () => {
  const bytes = Buffer.concat([input.subarray(0, 74), input.subarray(374)]);
  bytes.writeUInt32BE(bytes.length - 8, 4);
  bytes.writeUInt32BE(28, 42);
  bytes.set([0, 0, 0, 18], 52);
  const probe = aiffAst().probe(bytes);
  assert.deepEqual(probe.streams.map(stream => stream.codec_type), ["audio"]);
  assert.equal(probe.format.tags!.title, "Morning");
});

it("does not read an APIC payload beyond its declared ID3 chunk", () => {
  const bytes = Buffer.from(input);
  bytes.writeUInt32BE(28, 42);
  assert.throws(() => parseAiff(bytes), /Truncated|bounds/);
});

it("charges AIFF cover retention, stream count, pixels and frames to the shared budget", () => {
  assert.throws(() => parseAiff(input, { decodeAudio: false, limits: { maxMemoryBytes: 269 } }), /maxMemoryBytes/);
  assert.throws(() => parseAiff(input, { decodeAudio: false, limits: { maxStreams: 1 } }), /maxStreams/);
  assert.throws(() => parseAiff(input, { decodeAudio: false, limits: { maxPixelsPerFrame: 127 } }), /maxPixelsPerFrame/);
  assert.throws(() => parseAiff(input, { decodeAudio: false, limits: { maxFrames: 0 } }), /maxFrames/);
});
