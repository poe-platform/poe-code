import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { probeMkv } from "./containers/mkv.js";

for (const file of ["opus-delay.webm", "opus-remux.mkv"]) {
  it(`advances decoded Opus timestamps by pre-skip in ${file}`, () => {
    const bytes = readFileSync(new URL(`./fixtures/${file}`, import.meta.url));
    const probe = probeMkv(bytes, { showPackets: true, showFrames: true, limits: {
      maxMemoryBytes: 8388608, maxInputBytes: bytes.length, maxOutputBytes: 65536, maxCpuMs: 1000
    } });
    const frames = probe.frames!.filter(frame => frame.media_type === "audio");
    const packets = probe.packets!.filter(packet => packet.codec_type === "audio");
    assert.equal(packets[0]!.pts, -7);
    assert.equal(packets[0]!.dts, -7);
    for (const [index, frame] of frames.entries()) {
      // Recorded FFprobe 5.1.4: only the first decoded frame advances by 7 ms.
      const pts = index === 0 ? 0 : index * 20 - 6;
      const time = (pts / 1000).toFixed(6);
      assert.deepEqual([frame.pts, frame.pkt_dts, frame.best_effort_timestamp], [pts, pts, pts]);
      assert.deepEqual([frame.pts_time, frame.pkt_dts_time, frame.best_effort_timestamp_time], [time, time, time]);
      if (index) assert.equal(frame.pts, packets[index]!.pts);
    }
  });
}
