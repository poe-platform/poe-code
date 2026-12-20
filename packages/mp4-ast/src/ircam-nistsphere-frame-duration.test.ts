import assert from "node:assert/strict";
import { it } from "node:test";
import { ircamAst } from "./containers/ircam.js";
import { nistSphereAst } from "./containers/nistsphere.js";
import cases from "./fixtures/ircam-nistsphere-frame-duration.json" with { type: "json" };

// Recorded PCM16 values from FFprobe 5.1.4, using the FFmpeg 7.1 frame schema.
for (const { name, inputHex, expected } of cases) {
  it(`reports FFmpeg 7 frame duration fields for ${name}`, () => {
    const bytes = Buffer.from(inputHex, "hex");
    const ast = name.startsWith("ircam/") ? ircamAst() : nistSphereAst();
    const limits = { maxInputBytes: bytes.length, maxMemoryBytes: 8388608, maxCpuMs: 1000 };
    const probe = ast.probe(bytes, { showFrames: true, showPackets: true, limits });
    assert.equal(probe.format.start_time, undefined);
    assert.equal(probe.format.duration, (Number(name.split("/")[1]) / 8000).toFixed(6));
    assert.deepEqual(probe.frames?.map(frame => Object.fromEntries(
      Object.entries(frame).filter(([key]) => ["pts", "pkt_duration", "pkt_duration_time", "duration", "duration_time"].includes(key))
    )), expected.frames);
    assert.deepEqual(probe.packets?.map(({ pts, duration, duration_time }) => ({ pts, duration, duration_time })), expected.frames);
    const doc = ast.parse(bytes, { decodeAudio: false, limits });
    for (const sample of doc.tracks[0]!.samples) assert.equal(sample.data.buffer, bytes.buffer);
  });
}
