import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { amrAst } from "./containers/amr.js";
import { mp4Ast } from "./mp4.js";

for (const band of ["nb", "wb"] as const) {
  const rate = band === "nb" ? 8000 : 16000;
  const input = readFileSync(new URL(`./fixtures/amr-copy-${band}.amr`, import.meta.url));
  for (const count of [3, 5]) {
    it(`omits unknown standalone AMR-${band} stream starts for ${count} frames`, () => {
      const bytes = input.subarray(0, (band === "nb" ? 6 : 9) + count * (band === "nb" ? 32 : 61));
      for (const showPackets of [false, true]) {
        const probe = amrAst().probe(bytes, { showPackets, limits: { maxMemoryBytes: count * 128 } });
        assert.equal(probe.streams[0]!.start_pts, undefined);
        assert.equal(probe.streams[0]!.start_time, undefined);
        assert.equal(probe.streams[0]!.time_base, `1/${rate}`);
        if (showPackets) {
          assert.equal(probe.packets!.length, count);
          for (const [index, packet] of probe.packets!.entries()) {
            assert.equal(packet.pts, index * rate / 50);
            assert.equal(packet.dts, index * rate / 50);
            assert.equal(packet.pts_time, (index / 50).toFixed(6));
            assert.equal(packet.dts_time, (index / 50).toFixed(6));
          }
        }
      }
    });
  }

  it(`preserves AMR-${band} stream starts in 3GP`, () => {
    const bytes = readFileSync(new URL(`./fixtures/amr-copy-${band}.3gp`, import.meta.url));
    const probe = mp4Ast().probe(bytes);
    assert.equal(probe.streams[0]!.start_pts, 0);
    assert.equal(probe.streams[0]!.start_time, "0.000000");
  });
}
