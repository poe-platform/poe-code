import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { nistSphereAst, probeNistSphereMetadata } from "./containers/nistsphere.js";
import cases from "./fixtures/nistsphere-g711.json" with { type: "json" };

// Exact inputs, decoded PCM16 and packet hashes recorded with FFmpeg WASM 5.1.4.
for (const fixture of cases) {
  const bytes = Buffer.from(fixture.inputHex, "hex");
  const ast = nistSphereAst();

  it(`decodes and preserves ${fixture.name} packets`, () => {
    const sliced = Buffer.concat([Buffer.alloc(19), bytes]).subarray(19);
    const track = ast.parse(sliced).tracks[0]!;
    const audio = track.decodedAudio!;
    const pcm = Buffer.alloc(fixture.frames * fixture.channels * 2);
    for (let frame = 0; frame < fixture.frames; frame++) {
      for (let channel = 0; channel < fixture.channels; channel++) {
        pcm.writeInt16LE(audio.channelData[channel]![frame]! * 32768,
          (frame * fixture.channels + channel) * 2);
      }
    }
    assert.equal(pcm.toString("hex"), fixture.decodedHex);
    const packets = Buffer.concat(track.samples.map(sample => sample.data));
    assert.equal(createHash("sha256").update(packets).digest("hex"), fixture.packetHash);
    assert.deepEqual(packets, bytes.subarray(1024));
    assert.equal(track.samples[0]!.offset, 1024);
    const probe = ast.probe(sliced, { showPackets: true });
    const stream = probe.streams[0]!;
    assert.equal(stream.codec_name, fixture.codec);
    assert.equal(stream.sample_rate, String(fixture.rate));
    assert.equal(stream.channels, fixture.channels);
    assert.equal(stream.bits_per_sample, 8);
    assert.equal(stream.duration_ts, fixture.frames);
    assert.equal(probe.packets![0]!.pos, "1024");
    assert.equal(probe.packets!.reduce((sum, packet) => sum + Number(packet.size), 0), packets.length);
  });

  it(`accepts case-insensitive ${fixture.codec} coding names`, () => {
    const names = fixture.codec === "pcm_mulaw" ? ["ULAW", "mu-law", "MU-LAW"] : ["ALAW"];
    for (const name of names) {
      const input = Buffer.from(bytes);
      input.fill(0, 0, 1024);
      input.write(`NIST_1A\n   1024\nchannel_count -i ${fixture.channels}\nsample_rate -i ${fixture.rate}\nsample_n_bytes -i 1\nsample_byte_format -s1 1\nsample_coding -s${name.length} ${name}\nend_head\n`);
      assert.equal(ast.probe(input).streams[0]!.codec_name, fixture.codec);
    }
  });

  for (const declared of [true, false]) {
    it(`probes ${fixture.name}, sample count ${declared ? "declared" : "inferred"}, without reading payload`, async () => {
      const input = Buffer.from(bytes);
      if (!declared) input.write("unused_count", input.indexOf("sample_count"));
      const source = { size: input.length, async read(offset: number, length: number) {
        assert.ok(offset + length <= 1024, "must not read sample data");
        return input.subarray(offset, offset + length);
      } };
      const resident = ast.probe(input);
      const result = await probeNistSphereMetadata(source, { limits: { maxMemoryBytes: 2048 } });
      assert.equal(result.streams[0]!.duration_ts, fixture.frames);
      assert.deepEqual(result.format, resident.format);
      assert.equal(result.streams[0]!.bit_rate, resident.streams[0]!.bit_rate);
      for (const limits of [{ maxInputBytes: input.length - 1 }, { maxMemoryBytes: 2047 },
        { maxDurationSeconds: (fixture.frames - 1) / fixture.rate }, { maxSamplesPerTrack: 0 },
        { maxStreams: 0 }, { maxCpuMs: -1 }]) {
        assert.throws(() => ast.parse(input, { limits }), /Resource limit exceeded/);
        await assert.rejects(probeNistSphereMetadata(source, { limits }), /Resource limit exceeded/);
      }
      assert.throws(() => ast.parse(input, { limits: { maxMemoryBytes: 2048 } }), /Resource limit exceeded/);
      assert.equal(ast.parse(input, { decodeAudio: false, limits: { maxMemoryBytes: 2048 } })
        .tracks[0]!.decodedAudio, undefined);
    });
  }

  it(`accounts for one-byte ${fixture.codec} packets in header-only probes`, async () => {
    const input = Buffer.concat([bytes.subarray(0, 1024), Buffer.alloc(1025 * fixture.channels)]);
    input.write("unused_count", input.indexOf("sample_count"));
    const source = { size: input.length, async read(offset: number, length: number) {
      return input.subarray(offset, offset + length);
    } };
    assert.equal((await probeNistSphereMetadata(source)).streams[0]!.duration_ts, 1025);
    await assert.rejects(probeNistSphereMetadata(source, { limits: { maxSamplesPerTrack: 2 } }), /Resource limit exceeded/);
  });

  for (const [before, after] of [
    ["sample_sig_bits -i 8", "sample_sig_bits -i 7"],
    ["sample_byte_format -s1 1", "sample_byte_format -s1 0"],
    ["end_head", "bad_head"]
  ]) {
    it(`rejects invalid ${fixture.codec} header: ${after}`, () => {
      const input = Buffer.from(bytes);
      const offset = input.indexOf(before!);
      assert.ok(offset >= 0);
      input.write(after!, offset);
      assert.throws(() => ast.parse(input));
      assert.throws(() => ast.probe(input));
    });
  }
}
