import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { aviAst } from "./containers/avi.js";
import { nutAst } from "./containers/nut.js";
import { y4mAst } from "./containers/adapters.js";

// Recorded FFprobe 7.0.2: three rawvideo frames at 5 and 6 fps, with Y4M controls.
const cases = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/rawvideo-frame-duration.json.gz", import.meta.url))).toString()) as {
  name: string;
  hex: string;
  timeBase: string;
  frames: Record<string, unknown>[];
}[];

for (const { name, hex, timeBase, frames } of cases) {
  it(`reports modern ${name} frame durations in stream ticks`, () => {
    const bytes = Buffer.from(hex, "hex");
    const ast = name.startsWith("avi") ? aviAst() : name.startsWith("nut") ? nutAst() : y4mAst();
    const result = ast.probe(bytes, { showFrames: true, showPackets: true,
      limits: { maxInputBytes: bytes.length, maxMemoryBytes: 65536 } });
    assert.equal(result.streams[0]!.time_base, timeBase);
    assert.deepEqual(result.frames!.map(frame => Object.fromEntries(Object.entries(frame).filter(([key]) =>
      ["stream_index", "pts", "pts_time", "duration", "duration_time", "pkt_duration", "pkt_duration_time", "width", "height", "pix_fmt"].includes(key)
    ))), frames);
    assert.deepEqual(result.packets!.map(({ pts, pts_time, duration, duration_time }) =>
      ({ pts, pts_time, duration, duration_time })), frames.map(({ pts, pts_time, duration, duration_time }) =>
      ({ pts, pts_time, duration, duration_time })));
    assert.equal(bytes.toString("hex"), hex);
  });
}
