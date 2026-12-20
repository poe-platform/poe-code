import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { amrAst } from "./containers/amr.js";
import { mp4Ast } from "./mp4.js";

// libavformat estimates standalone AMR duration only when the source size is known.
for (const band of ["nb", "wb"]) {
  const rate = band === "nb" ? 8000 : 16000;
  const input = readFileSync(new URL(`./fixtures/amr-copy-${band}.amr`, import.meta.url));
  for (const count of [3, 5]) for (const seekable of [undefined, true, false]) {
    it(`reports AMR-${band} duration for ${count} frames with seekable=${seekable}`, () => {
      const bytes = input.subarray(0, (band === "nb" ? 6 : 9) + count * (band === "nb" ? 32 : 61));
      const probe = amrAst().probe(bytes, {
        seekable, showPackets: true, showFrames: true,
        limits: { maxInputBytes: bytes.length, maxMemoryBytes: count * 128, maxSamplesPerTrack: count }
      });
      const duration = seekable === false ? undefined : (count / 50).toFixed(6);
      assert.equal(probe.streams[0]!.duration, duration);
      assert.equal(probe.streams[0]!.duration_ts, seekable === false ? undefined : count * rate / 50);
      assert.equal(probe.format.duration, duration);
      assert.equal(probe.streams[0]!.nb_read_packets, String(count));
      assert.equal(probe.streams[0]!.nb_read_frames, String(count));
      for (const records of [probe.packets!, probe.frames!]) {
        assert.equal(records.length, count);
        for (const [index, record] of records.entries()) {
          assert.equal(record.pts, index * rate / 50);
          assert.equal(record.duration, rate / 50);
          assert.equal(record.duration_time, "0.020000");
        }
      }
    });
  }

  it(`preserves AMR-${band} duration declared by 3GP on a pipe`, () => {
    const bytes = readFileSync(new URL(`./fixtures/amr-copy-${band}.3gp`, import.meta.url));
    const plugin = mp4Ast();
    const file = plugin.probe(bytes, { seekable: true, showPackets: true });
    const pipe = plugin.probe(bytes, { seekable: false, showPackets: true });
    assert.ok(Number(file.format.duration) > 0);
    assert.ok(file.streams[0]!.duration_ts! > 0);
    assert.equal(pipe.format.duration, file.format.duration);
    assert.equal(pipe.streams[0]!.duration, file.streams[0]!.duration);
    assert.equal(pipe.streams[0]!.duration_ts, file.streams[0]!.duration_ts);
    assert.deepEqual(pipe.packets, file.packets);
  });
}
