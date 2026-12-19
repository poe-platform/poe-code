import assert from "node:assert/strict";
import { it } from "node:test";
import { encodeWav } from "@poe-code/audio-ast";
import { aiffAst, probeWavSource, probeWavStream, wavAst } from "./index.js";
import type { MediaProbePacket, MediaProbeFrame } from "./types.js";

// FFmpeg n7.0.2 libavcodec/pcm.c exposes input precision for S32 decoder output.
for (const format of ["wav", "aiff"]) for (const bits of [8, 16, 24, 32] as const) {
  for (const [channels, rate] of (bits < 24 ? [[1, 8000]] : [[1, 8000], [2, 8000], [1, 44100], [2, 44100]]) as readonly (readonly [number, number])[]) {
    it(`preserves ${format} PCM${bits}, ${channels} channels at ${rate} Hz`, async () => {
      const samples = 4113, block = channels * bits / 8;
      let bytes: Uint8Array;
      if (format === "wav") {
        bytes = encodeWav({ sampleRate: rate, channels: Array.from({ length: channels }, () => new Float64Array(samples)) }, { bitsPerSample: bits });
      } else {
        const size = samples * block;
        const aiff = Buffer.alloc(54 + size + size % 2);
        Buffer.from("464f524d0000000041494646434f4d4d000000120001000010110018400bfa0000000000000053534e44000000000000000000000000", "hex").copy(aiff);
        aiff.writeUInt32BE(aiff.length - 8, 4);
        aiff.writeUInt16BE(channels, 20);
        aiff.writeUInt16BE(bits, 26);
        // Exact AIFF extended-precision encodings of 8000 and 44100 Hz.
        aiff.writeUInt16BE(rate === 8000 ? 0x400b : 0x400e, 28);
        aiff.writeUInt32BE(rate === 8000 ? 0xfa000000 : 0xac440000, 30);
        aiff.writeUInt32BE(size + 8, 42);
        bytes = aiff;
      }
      const packetSamples = format === "aiff" ? Math.floor(4096 / block) : rate === 8000 ? 512 : 4096;
      const packets: Pick<MediaProbePacket, "pts" | "size" | "pos" | "duration" | "duration_time">[] = [];
      const frames: Pick<MediaProbeFrame, "pts" | "pkt_size" | "pkt_pos" | "duration" | "duration_time" | "nb_samples">[] = [];
      for (let pts = 0; pts < samples; pts += packetSamples) {
        const duration = Math.min(packetSamples, samples - pts);
        const size = String(duration * block), pos = String((format === "wav" ? 44 : 54) + pts * block);
        const durationTime = (duration / rate).toFixed(6);
        packets.push({ pts, size, pos, duration, duration_time: durationTime });
        frames.push({ pts, pkt_size: size, pkt_pos: pos, duration, duration_time: durationTime, nb_samples: duration });
      }
      const options = { showPackets: true, showFrames: true, limits: { maxMemoryBytes: 0 } };
      const probe = (format === "wav" ? wavAst() : aiffAst()).probe(bytes, options);
      const stream = probe.streams[0]!;
      assert.equal(stream.sample_fmt, bits > 16 ? "s32" : bits === 16 ? "s16" : "u8");
      assert.equal(stream.bits_per_sample, bits);
      assert.equal(stream.bits_per_raw_sample, bits > 16 ? String(bits) : undefined);
      assert.equal(stream.nb_read_packets, format === "aiff" ? String(packets.length) : undefined);
      assert.equal(stream.nb_read_frames, format === "aiff" ? String(frames.length) : undefined);
      assert.deepEqual(probe.packets!.map(({ pts, size, pos, duration, duration_time }) =>
        ({ pts, size, pos, duration, duration_time })), packets);
      assert.deepEqual(probe.frames!.map(({ pts, pkt_size, pkt_pos, duration, duration_time, nb_samples }) =>
        ({ pts, pkt_size, pkt_pos, duration, duration_time, nb_samples })), frames);
      if (format === "wav") {
        let reads = 0;
        const source = await probeWavSource({ size: bytes.length, async read(offset, length) {
          reads++;
          assert.ok(offset + length <= 44, "metadata probing must not read the PCM payload");
          return bytes.subarray(offset, offset + length);
        } }, options);
        assert.equal(reads, 4);
        const streamed = await probeWavStream({ async *[Symbol.asyncIterator]() {
          for (let offset = 0; offset < bytes.length; offset += 509) yield bytes.subarray(offset, offset + 509);
        } }, options);
        for (const result of [source, streamed]) {
          assert.deepEqual(result.streams, probe.streams);
          assert.deepEqual([...result.packets!], probe.packets);
          assert.deepEqual([...result.frames!], probe.frames);
        }
      }
    });
  }
}
