import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { allMediaAsts } from "./containers/adapters.js";

// Recorded with FFmpeg/ffprobe 7.0.2. 32x32 red video at 25 fps and
// 48 kHz mono sine, 0.12 seconds; WMV2/WMA2, MPEG2/PCM, MPEG4/MP3, H264/AAC.
const references = JSON.parse(readFileSync(new URL("./fixtures/probe-containers/reference.json", import.meta.url), "utf8"));
for (const [name, reference] of Object.entries(references) as [string, {
  format: { format_name: string };
  streams: Record<string, unknown>[];
  packets: { stream_index: number; pts: number; size: string }[];
}][]) {
  const bytes = readFileSync(new URL(`./fixtures/probe-containers/${name}`, import.meta.url));
  it(`detects and probes native ${name} without decoding compressed streams`, () => {
    const plugin = allMediaAsts().find(plugin => plugin.detect(bytes));
    assert.ok(plugin, `Missing default AST for ${name}`);
    const probe = plugin.probe(bytes, { showPackets: true });
    assert.equal(probe.format.format_name, reference.format.format_name);
    assert.equal(probe.streams.length, reference.streams.length);
    for (const [i, expected] of reference.streams.entries()) {
      for (const [key, value] of Object.entries(expected)) {
        if (key !== "side_data_list") assert.deepEqual(probe.streams[i]![key as keyof typeof probe.streams[number]], value, key);
      }
    }
    // AST packets are grouped by stream, unlike native demux order.
    for (let i = 0; i < probe.streams.length; i++) {
      assert.deepEqual(probe.packets!.filter(packet => packet.stream_index === i).map(({ stream_index, pts, size }) => ({ stream_index, pts, size })),
        reference.packets.filter(packet => packet.stream_index === i));
    }
    const doc = plugin.parse(bytes, { decodeAudio: false, decodeFrames: false });
    for (const track of doc.tracks) {
      assert.equal(track.decodedAudio, undefined);
      assert.equal(track.decodedVideoFrames, undefined);
      assert.ok(Number.isFinite(track.duration));
      assert.ok(track.samples.every(sample => Number.isFinite(sample.duration)));
    }
  });

  it(`bounds ${name} input, streams and packets and rejects truncation`, () => {
    const plugin = allMediaAsts().find(plugin => plugin.detect(bytes));
    assert.ok(plugin);
    assert.throws(() => plugin.probe(bytes, { limits: { maxInputBytes: 8 } }), /limit/i);
    assert.throws(() => plugin.probe(bytes, { limits: { maxStreams: reference.streams.length - 1 } }), /limit/i);
    assert.throws(() => plugin.probe(bytes, { limits: { maxSamplesPerTrack: 1 } }), /limit/i);
    assert.throws(() => plugin.probe(bytes, { limits: { maxDurationSeconds: 0.01 } }), /limit/i);
    assert.throws(() => plugin.probe(bytes.subarray(0, 40)), /Invalid|Truncated|Missing/i);
  });
}

it("bounds fragmented ASF allocation before assembling media objects", () => {
  const bytes = readFileSync(new URL("./fixtures/probe-containers/fragmented.asf", import.meta.url));
  const plugin = allMediaAsts().find(plugin => plugin.id === "asf")!;
  assert.throws(() => plugin.probe(bytes, { limits: { maxMemoryBytes: 100 } }), /limit/i);
  assert.throws(() => plugin.probe(bytes.subarray(0, bytes.length - 1)), /bounds|Truncated/i);
});

it("accepts MXF run-in and rejects oversized BER lengths and metadata allocations", () => {
  const bytes = readFileSync(new URL("./fixtures/probe-containers/mpeg.mxf", import.meta.url));
  const plugin = allMediaAsts().find(plugin => plugin.id === "mxf")!;
  const withRunIn = Buffer.concat([Buffer.alloc(64, 0xff), bytes]);
  assert.equal(plugin.detect(withRunIn), true);
  assert.equal(plugin.probe(withRunIn).streams[0]!.codec_name, "mpeg2video");
  assert.throws(() => plugin.probe(bytes, { limits: { maxMemoryBytes: 1 } }), /limit/i);
  const damaged = Buffer.from(bytes);
  damaged[16] = 0x88;
  damaged.fill(0xff, 17, 25);
  assert.throws(() => plugin.probe(damaged), /bounds/i);
});
