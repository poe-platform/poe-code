import assert from "node:assert/strict";
import { it } from "node:test";
import { ircamAst } from "./containers/ircam.js";

function fixture(sampleRate: number, channels: number, frames: number, tailBytes = 0) {
  // A nonzero backing-buffer offset catches offsets measured from the buffer
  // instead of the beginning of the IRCAM file.
  const bytes = new Uint8Array(19 + 1024 + frames * channels * 2 + tailBytes).subarray(19);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  view.setUint32(0, 0x0001a364, true);
  view.setFloat32(4, sampleRate, true);
  view.setUint32(8, channels, true);
  view.setUint32(12, 2, true);
  for (let index = 1024; index < bytes.length; index++) bytes[index] = index % 251;
  return bytes;
}

// FFmpeg n7.1 ircamdec.c uses ff_pcm_read_packet. These PCM16 packet sizes
// follow ff_pcm_default_packet_size in libavformat/pcm.c.
for (const [sampleRate, boundary] of [[8000, 512], [16000, 1024], [44100, 4096]] as const) {
  for (const channels of [1, 2]) {
    for (const durations of [[321], [boundary - 1], [boundary], [boundary, 1], [boundary, boundary, 3]]) {
      it(`uses PCM packets for IRCAM ${sampleRate} Hz, ${channels} channels, ${durations.join("+")} frames`, () => {
        const frames = durations.reduce((sum, duration) => sum + duration, 0);
        const bytes = fixture(sampleRate, channels, frames);
        const doc = ircamAst().parse(bytes, { decodeAudio: false });
        const samples = doc.tracks[0]!.samples;
        let pts = 0;
        const expected = durations.map(duration => {
          const packet = { pts, duration, pos: String(1024 + pts * channels * 2), size: String(duration * channels * 2) };
          pts += duration;
          return packet;
        });
        assert.deepEqual(samples.map(({ pts, duration, offset, size }) =>
          ({ pts, duration, pos: String(offset), size: String(size) })), expected);
        assert.equal(doc.tracks[0]!.decodedAudio, undefined);
        for (const sample of samples) {
          assert.equal(sample.data.buffer, bytes.buffer);
          assert.equal(sample.data.byteOffset, bytes.byteOffset + sample.offset!);
          assert.deepEqual(sample.data, bytes.subarray(sample.offset!, sample.offset! + sample.size));
        }
        const probe = ircamAst().probe(bytes, { showPackets: true });
        assert.deepEqual(probe.packets?.map(({ pts, duration, pos, size }) => ({ pts, duration, pos, size })), expected);
      });
    }
    for (const frames of [boundary, boundary + 3]) {
      it(`retains incomplete IRCAM tails at ${sampleRate} Hz, ${channels} channels, ${frames} frames`, () => {
        const bytes = fixture(sampleRate, channels, frames, channels * 2 - 1);
        const samples = ircamAst().parse(bytes, { decodeAudio: false }).tracks[0]!.samples;
        assert.deepEqual(samples.map(({ pts, duration, offset, size }) => [pts, duration, offset, size]), [
          [0, boundary, 1024, boundary * channels * 2],
          [boundary, frames - boundary, 1024 + boundary * channels * 2, (frames - boundary + 1) * channels * 2 - 1]
        ]);
        assert.equal(samples[1]!.data.buffer, bytes.buffer);
        assert.equal(samples[1]!.data.byteOffset, bytes.byteOffset + samples[1]!.offset!);
      });
    }
  }
}

it("applies the IRCAM packet limit to the three reused PCM packets", () => {
  const bytes = fixture(44100, 1, 8195);
  const doc = ircamAst().parse(bytes, { decodeAudio: false, limits: { maxSamplesPerTrack: 3 } });
  assert.deepEqual(doc.tracks[0]!.samples.map(sample => sample.duration), [4096, 4096, 3]);
  assert.throws(() => ircamAst().parse(bytes, { decodeAudio: false, limits: { maxSamplesPerTrack: 2 } }), /maxSamplesPerTrack/);
});
