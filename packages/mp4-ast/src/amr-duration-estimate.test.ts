import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { amrAst } from "./containers/amr.js";
import { MediaBudgetTracker } from "./types.js";

// Recorded FFprobe 5.1.4 estimates with FFmpeg 7 field names. Include both
// sides of each first 1024-byte parser boundary, then repeated boundaries.
for (const [band, count, bitRate, ticks, duration, formatRate] of [
  ["nb", 31, "12800", 4960, "0.620000", "12877"],
  ["nb", 32, "12800", 5120, "0.640000", "12875"],
  ["nb", 33, "12400", 5450, "0.681250", "12471"],
  ["nb", 34, "12400", 5615, "0.701875", "12469"],
  ["nb", 64, "12400", 10570, "1.321250", "12436"],
  ["nb", 128, "12400", 21141, "2.642625", "12417"],
  ["wb", 16, "24400", 5120, "0.320000", "24625"],
  ["wb", 17, "24400", 5440, "0.340000", "24611"],
  ["wb", 18, "23200", 6058, "0.378625", "23389"],
  ["wb", 32, "23600", 10587, "0.661688", "23709"],
  ["wb", 64, "23600", 21174, "1.323375", "23654"],
  ["wb", 128, "23600", 42348, "2.646750", "23627"]
] as const) {
  it(`estimates standalone AMR-${band} metadata for ${count} frames without changing playback`, () => {
    const header = band === "nb" ? 6 : 9;
    const size = band === "nb" ? 32 : 61;
    const sampleRate = band === "nb" ? 8000 : 16000;
    const fixture = readFileSync(new URL(`./fixtures/amr-copy-${band}.amr`, import.meta.url));
    const bytes = new Uint8Array(header + count * size);
    bytes.set(fixture.subarray(0, header));
    const available = (fixture.length - header) / size;
    for (let i = 0; i < count; i++) {
      const offset = header + (i % available) * size;
      bytes.set(fixture.subarray(offset, offset + size), header + i * size);
    }
    const budget = new MediaBudgetTracker({ maxInputBytes: bytes.length, maxMemoryBytes: count * 128,
      maxDurationSeconds: count / 50 });
    const probe = amrAst().probe(bytes, { budget, showPackets: true, showFrames: true });
    assert.equal(probe.streams[0]!.bit_rate, bitRate);
    assert.equal(probe.streams[0]!.duration_ts, ticks);
    assert.equal(probe.streams[0]!.duration, duration);
    assert.equal(probe.format.duration, duration);
    assert.equal(probe.format.bit_rate, formatRate);
    assert.equal(probe.streams[0]!.nb_read_packets, String(count));
    assert.equal(probe.streams[0]!.nb_read_frames, String(count));
    assert.equal(probe.packets!.length, count);
    assert.equal(probe.frames!.length, count);
    for (const [i, packet] of probe.packets!.entries()) {
      assert.equal(packet.pos, String(header + i * size));
      assert.equal(packet.pts, i * sampleRate / 50);
      assert.equal(packet.duration, sampleRate / 50);
      assert.equal(probe.frames![i]!.duration, sampleRate / 50);
    }
    assert.equal(budget.getStats().peakMemoryBytes, count * 128);
    assert.equal(budget.getStats().decodedFrames, 0);
    const doc = amrAst().parse(bytes, { decodeAudio: false });
    assert.equal(doc.durationSeconds, count / 50);
    assert.equal(doc.tracks[0]!.duration, count * sampleRate / 50);
    assert.equal(doc.tracks[0]!.samples[0]!.data.buffer, bytes.buffer);
    assert.deepEqual(amrAst().serialize(doc, { audioCodec: "copy" }), bytes);
    if (count === (band === "nb" ? 33 : 18)) {
      const pipe = amrAst().probe(bytes, { seekable: false });
      assert.equal(pipe.streams[0]!.bit_rate, bitRate);
      assert.equal(pipe.format.bit_rate, bitRate);
      assert.equal(pipe.streams[0]!.duration_ts, undefined);
      assert.equal(pipe.format.duration, undefined);
    }
  });
}
