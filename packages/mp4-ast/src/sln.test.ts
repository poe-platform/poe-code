import assert from "node:assert/strict";
import { it } from "node:test";
import { allMediaAsts, createMediaAstRegistry } from "./containers/adapters.js";

const registry = createMediaAstRegistry(allMediaAsts());

it("registers SLN as demux-only PCM16LE with 8 kHz mono defaults", () => {
  const sln = registry.findById("sln");
  assert.ok(sln);
  const bytes = Uint8Array.of(0x01, 0x40, 0xff, 0xbf);
  assert.equal(registry.detect(bytes, "input.sln"), sln);
  assert.equal(registry.detect(bytes, undefined, "sln"), sln);
  assert.equal(sln.detect(bytes), false);
  assert.equal(sln.canMux, false);
  assert.deepEqual(sln.supportedAudioCodecs, ["pcm_s16le"]);
  const doc = sln.parse(bytes);
  assert.equal(doc.containerFormat, "sln");
  assert.equal(doc.timescale, 8000);
  assert.equal(doc.tracks[0]!.decodedAudio!.channels, 1);
  assert.deepEqual(Array.from(doc.tracks[0]!.decodedAudio!.channelData[0]!), [16385 / 32768, -16385 / 32768]);
  assert.throws(() => sln.serialize(doc), /SLN.*output/);
  assert.equal(registry.findById("s16le")!.parse(bytes).timescale, 44100);
});

it("honors explicit SLN parameters and existing resource limits", () => {
  const sln = registry.findById("sln");
  assert.ok(sln);
  const bytes = new Uint8Array(8226);
  const options = { decodeAudio: false, limits: { maxMemoryBytes: 0, maxInputBytes: bytes.length, maxSamplesPerTrack: 9 } };
  assert.equal(sln.parse(bytes, options).tracks[0]!.samples.length, 9);
  const overridden = sln.parse(bytes, { ...options, sampleRate: 16000, channels: 2 });
  assert.equal(overridden.timescale, 16000);
  assert.equal(overridden.tracks[0]!.codecDescriptions[0]!.channels, 2);
  assert.throws(() => sln.parse(bytes, { limits: { maxInputBytes: bytes.length - 1 } }), /maxInputBytes/);
  assert.throws(() => sln.parse(bytes, { limits: { maxMemoryBytes: 0 } }), /maxMemoryBytes/);
  assert.throws(() => sln.parse(bytes, { decodeAudio: false, limits: { maxSamplesPerTrack: 8 } }), /maxSamplesPerTrack/);
  assert.throws(() => sln.parse(bytes, { limits: { maxDurationSeconds: 0.5 } }), /maxDurationSeconds/);
});

// FFmpeg n7.0.2 pcmdec.c/pcm.c: SLN packets contain up to 512 mono samples.
for (const samples of [37, 4096, 4113]) for (const seekable of [true, false]) {
  it(`reports ${samples} SLN samples with seekable=${seekable}`, () => {
    const sln = registry.findById("sln");
    assert.ok(sln);
    const count = Math.ceil(samples / 512);
    const probe = sln.probe(new Uint8Array(samples * 2), {
      seekable, decodeAudio: false, showPackets: true, showFrames: true,
      limits: { maxInputBytes: samples * 2, maxMemoryBytes: 0, maxSamplesPerTrack: count, maxCpuMs: 1000 }
    });
    const stream = probe.streams[0]!;
    assert.equal(stream.codec_name, "pcm_s16le");
    assert.equal(stream.sample_rate, "8000");
    assert.equal(stream.channels, 1);
    assert.equal(stream.time_base, "1/8000");
    assert.equal(stream.nb_read_packets, String(count));
    assert.equal(stream.nb_read_frames, String(count));
    assert.equal(stream.duration_ts, seekable ? samples : undefined);
    assert.equal(probe.format.format_name, "sln");
    assert.equal(probe.format.format_long_name, "Asterisk raw pcm");
    assert.equal(probe.format.size, seekable ? String(samples * 2) : undefined);
    assert.equal(probe.format.duration, seekable ? (samples / 8000).toFixed(6) : undefined);
    assert.equal(probe.format.bit_rate, "128000");
    const expected = Array.from({ length: count }, (_, index) => {
      const start = index * 512;
      return [start, Math.min(512, samples - start), String(start * 2)] as const;
    });
    assert.deepEqual(probe.packets!.map(packet => [packet.pts, packet.duration, packet.pos, packet.size]),
      expected.map(([start, duration, pos]) => [start, duration, pos, String(duration * 2)]));
    assert.deepEqual(probe.frames!.map(frame => [frame.pts, frame.nb_samples, frame.pkt_pos, frame.channel_layout]),
      expected.map(record => [...record, "mono"]));
  });
}
