import assert from "node:assert/strict";
import { it } from "node:test";
import { mp3Ast } from "./index.js";

const options = { filename: "input.mp3", showPackets: true, showFrames: true };
function fixture() {
  const bytes = new Uint8Array(10 + 384 * 52 + 128);
  bytes.set([73, 68, 51, 4, 0, 0, 0, 0, 0, 0]);
  for (let i = 0; i < 52; i++) bytes.set([255, 251, 148, 0], 10 + i * 384);
  bytes.set(new TextEncoder().encode("Info"), 10 + 36);
  bytes.set(new TextEncoder().encode("TAG"), bytes.length - 128);
  return bytes;
}
it("reads actual 48 kHz frames, excluding ID3 and Info metadata", async () => {
  const bytes = fixture(), plugin = mp3Ast();
  async function* chunks() {
    const borrowed = new Uint8Array(13);
    for (let pos = 0; pos < bytes.length; pos += 13) {
      const length = Math.min(13, bytes.length - pos);
      borrowed.set(bytes.subarray(pos, pos + length)); yield borrowed.subarray(0, length);
    }
    borrowed.fill(0);
  }
  const expected = plugin.probe(bytes, options);
  for (const result of [expected,
    await plugin.probeMetadata!({ size: bytes.length, async read(offset, length) { return bytes.slice(offset, offset + Math.min(length, 7)); } }, options),
    await plugin.probeMetadataStream!(chunks(), options)]) {
    const packets = Array.from(result.packets!), frames = Array.from(result.frames!);
    assert.equal(packets.length, 51); assert.equal(frames.length, 51);
    assert.equal(result.streams[0]!.nb_frames, undefined);
    assert.equal(result.streams[0]!.sample_rate, "48000");
    assert.equal(result.streams[0]!.time_base, "1/14112000");
    assert.deepEqual(packets.map(p => [p.pts, p.duration, p.size, p.pos]),
      Array.from({ length: 51 }, (_, i) => [i * 338688, 338688, "384", String(394 + i * 384)]));
    assert.equal(frames[0]!.nb_samples, 1152);
  }
});
it("skips later MPEG bodies in seekable metadata probes", async () => {
  const bytes = fixture(), reads: [number, number][] = [];
  const result = await mp3Ast().probeMetadata!({ size: bytes.length, async read(offset, length) {
    reads.push([offset, length]);
    return bytes.subarray(offset, offset + length);
  } }, options);
  assert.equal(result.streams[0]!.sample_rate, "48000");
  assert.equal(result.streams[0]!.nb_read_packets, "51");
  assert.equal(result.streams[0]!.nb_read_frames, "51");
  assert.equal(Array.from(result.packets!).length, 51);
  assert.equal(Array.from(result.frames!).length, 51);
  assert.deepEqual(reads, [
    [0, 4], [4, 6], [10, 4], [14, 380],
    ...Array.from({ length: 51 }, (_, i): [number, number] => [394 + i * 384, 4]),
    [bytes.length - 128, 4], [bytes.length - 124, 124],
    [0, 3], [0, 10] // Bounded ID3 picture discovery.
  ]);
});
it("checks later MPEG headers and frame ends before skipping bodies", async () => {
  const complete = fixture().subarray(0, 10 + 384 * 3);
  const invalid = complete.slice();
  invalid[10 + 384 * 2] = 0;
  for (const bytes of [
    complete.subarray(0, complete.length - 1),
    ...[1, 2, 3].map(length => complete.subarray(0, 10 + 384 * 2 + length)),
    invalid
  ]) {
    await assert.rejects(mp3Ast().probeMetadata!({ size: bytes.length, async read(offset, length) {
      return bytes.subarray(offset, offset + length);
    } }), /MPEG/);
  }
});
it("observes cancellation at a later MPEG header", async () => {
  const bytes = fixture(), controller = new AbortController();
  await assert.rejects(mp3Ast().probeMetadata!({ size: bytes.length, async read(offset, length) {
    if (offset === 394) controller.abort(new Error("cancelled header"));
    return bytes.subarray(offset, offset + length);
  } }, { signal: controller.signal }), { message: "cancelled header" });
});
it("keeps full packet bytes when parsing MP3 audio", () => {
  const bytes = fixture();
  bytes.fill(37, 398, 10 + 384 * 2);
  const samples = mp3Ast().parse(bytes).tracks[0]!.samples;
  assert.equal(samples.length, 51);
  assert.deepEqual(samples[0]!.data, bytes.subarray(394, 10 + 384 * 2));
});
it("preserves late source errors and completion cancellation", async () => {
  const plugin = mp3Ast();
  await assert.rejects(plugin.probeMetadataStream!({ async *[Symbol.asyncIterator]() { yield new Uint8Array(4); throw new Error("late source"); } }), { message: "late source" });
  const controller = new AbortController();
  await assert.rejects(plugin.probeMetadataStream!({ async *[Symbol.asyncIterator]() { yield new Uint8Array(4); controller.abort(new Error("cancelled end")); } }, { signal: controller.signal }), { message: "cancelled end" });
});
it("rejects invalid sizes and observes cancellation during record replay", async () => {
  const plugin = mp3Ast();
  for (const size of [-1, NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(plugin.probeMetadata!({ size, async read() { throw new Error("payload read"); } }), /Invalid MP3 source size/);
  }
  const controller = new AbortController(), bytes = fixture();
  const result = await plugin.probeMetadata!({ size: bytes.length, async read(offset, length) { return bytes.slice(offset, offset + length); } }, { ...options, signal: controller.signal });
  const packets = result.packets![Symbol.iterator](); packets.next();
  controller.abort(new Error("cancelled replay"));
  assert.throws(() => packets.next(), /cancelled replay/);
});
it("applies Xing encoder delay and padding to decoded frame timestamps", async () => {
  const bytes = fixture();
  bytes.set(new TextEncoder().encode("Lavc"), 10 + 44);
  // 576 encoder-delay samples and 576 padding samples; decoder delay is 529.
  bytes.set([36, 2, 64], 10 + 44 + 21);
  const plugin = mp3Ast();
  const result = plugin.probe(bytes, options);
  for (const probe of [result,
    await plugin.probeMetadata!({ size: bytes.length, async read(offset, length) { return bytes.slice(offset, offset + length); } }, options),
    await plugin.probeMetadataStream!({ async *[Symbol.asyncIterator]() {
      for (let offset = 0; offset < bytes.length; offset += 97) yield bytes.subarray(offset, offset + 97);
    } }, options)]) {
    assert.equal(probe.streams[0]!.start_pts, 324870);
    assert.equal(probe.streams[0]!.start_time, "0.023021");
    assert.equal(probe.format.start_time, "0.023021");
    assert.equal(probe.streams[0]!.duration_ts, 51 * 338688);
    assert.equal(probe.format.duration, "1.224000");
  }
  const frames = result.frames!;
  assert.equal(frames.length, 51);
  assert.equal(frames[0]!.pts, 324870);
  assert.equal(frames[0]!.nb_samples, 47);
  assert.equal(frames.at(-1)!.nb_samples, 1105);
});
for (const [header, size, samples, rate] of [
  [[255, 251, 146, 0], 418, 1152, 44100],
  [[255, 243, 128, 192], 208, 576, 22050],
  [[255, 227, 128, 192], 417, 576, 11025]
] as const) {
  it(`reads padded MPEG frames at ${rate} Hz`, async () => {
    const nextSize = size + (header[2] & 2 ? -1 : 1);
    const bytes = new Uint8Array(size + nextSize);
    bytes.set(header); bytes.set([header[0], header[1], header[2] ^ 2, header[3]], size);
    const result = mp3Ast().probe(bytes, options);
    assert.deepEqual(result.packets!.map(p => Number(p.size)), [size, nextSize]);
    assert.equal(result.packets![1]!.pts, samples * 14112000 / rate);
    assert.equal(result.frames![1]!.nb_samples, samples);
  });
}
it("rejects truncated frames and inputs without audio instead of inventing packets", async () => {
  for (const bytes of [new Uint8Array(), new Uint8Array(417), fixture().subarray(0, 500)]) {
    assert.throws(() => mp3Ast().probe(bytes, options));
    await assert.rejects(mp3Ast().probeMetadataStream!({ async *[Symbol.asyncIterator]() { yield bytes; } }, options));
  }
});

it("uses each VBR frame's bitrate to locate the next packet", () => {
  const bytes = new Uint8Array(384 + 576 + 192);
  bytes.set([255, 251, 148, 0]);
  bytes.set([255, 251, 180, 0], 384);
  bytes.set([255, 251, 84, 0], 960);
  const result = mp3Ast().probe(bytes, options);
  assert.deepEqual(result.packets!.map(p => [p.pos, p.size, p.pts]), [
    ["0", "384", 0], ["384", "576", 338688], ["960", "192", 677376]
  ]);
});
