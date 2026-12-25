import assert from "node:assert/strict";
import { it } from "node:test";
import reference from "./fixtures/raw-g726-probe.json" with { type: "json" };
import { g726Ast } from "./containers/raw-g726.js";
import { MediaBudgetTracker } from "./types.js";

for (const recorded of reference.cases) {
  it(`probes ${recorded.bytes} raw G.726 bytes like recorded FFprobe`, () => {
    const bytes = Uint8Array.from({ length: recorded.bytes }, (_, i) => i % 256);
    const plugin = g726Ast();
    assert.equal(plugin.canDemux, true);
    assert.equal(plugin.detect(bytes), false);
    const result = plugin.probe(bytes, { showPackets: true });
    const stream = result.streams[0]!;
    const keys = new Set([...Object.keys(recorded.stream), "id", "tags", "start_pts", "start_time", "duration", "duration_ts", "nb_frames"]);
    assert.deepEqual(JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(stream).filter(([key]) => keys.has(key))))), recorded.stream);
    assert.deepEqual([...result.packets!], recorded.packets);
    for (const [key, value] of Object.entries(recorded.format)) assert.deepEqual(result.format[key as keyof typeof result.format], value, key);
    assert.equal(result.format.start_time, undefined);
    assert.deepEqual(Buffer.concat(result.packets!.map(packet => Buffer.from(result.packetData!.get(`${packet.pos}:${packet.size}`)!))), Buffer.from(bytes));
    assert.deepEqual(plugin.serialize(plugin.parse(bytes, { decodeAudio: false }), { audioCodec: "copy" }), bytes);
  });
}

it("does not estimate raw G.726 pipe duration from buffered bytes", () => {
  const result = g726Ast().probe(new Uint8Array(320), { seekable: false, showPackets: true });
  assert.equal(result.streams[0]!.duration, undefined);
  assert.equal(result.streams[0]!.duration_ts, undefined);
  assert.equal(result.format.duration, undefined);
  assert.equal(result.format.size, undefined);
  assert.equal(result.format.bit_rate, "32000");
  assert.equal(result.packets![0]!.duration, 7200);
});

it("bounds raw G.726 parsing and rejects unsupported stream settings", () => {
  const plugin = g726Ast(), bytes = new Uint8Array(1021);
  for (const [limit, value] of Object.entries({ maxInputBytes: 1020, maxStreams: 0, maxSamplesPerTrack: 1, maxDurationSeconds: 0.25, maxMemoryBytes: 0 })) {
    assert.throws(() => plugin.parse(bytes, { decodeAudio: false, limits: { [limit]: value } }), { limitName: limit });
  }
  const budget = new MediaBudgetTracker();
  budget.checkCpu = () => { throw new Error("CPU budget exhausted"); };
  assert.throws(() => plugin.parse(new Uint8Array(), { budget }), /CPU budget/);
  assert.throws(() => plugin.parse(bytes, { sampleRate: 16000 }), /8000/);
  assert.throws(() => plugin.parse(bytes, { channels: 2 }), /mono/);
  const decoded = plugin.parse(new Uint8Array(320));
  assert.equal(decoded.tracks[0]!.decodedAudio?.channelData[0]?.length, 640);
});
