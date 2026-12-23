import assert from "node:assert/strict";
import { it } from "node:test";
import { lrcAst } from "./containers/lrc.js";
import { serializeSubtitleDocument } from "./containers/adapters.js";

// Recorded FFprobe 7.0.2 packet timing for this two-line LRC fixture.
it("reports the signed unknown LRC packet duration while retaining subtitle export timing", () => {
  const bytes = new TextEncoder().encode("[00:01.25]Hello world\n[00:03.00]Second line\n");
  const plugin = lrcAst();
  const probe = plugin.probe(bytes, { showPackets: true });
  assert.deepEqual(probe.packets!.map(({ pts, pts_time, duration, duration_time }) =>
    ({ pts, pts_time, duration, duration_time })), [
    { pts: 1250, pts_time: "1.250000", duration: 1750, duration_time: "1.750000" },
    { pts: 3000, pts_time: "3.000000", duration: -1, duration_time: "-0.001000" }
  ]);
  const doc = plugin.parse(bytes);
  assert.equal(doc.tracks[0]!.samples.at(-1)!.duration, 0xffffffff);
  assert.equal(new TextDecoder().decode(serializeSubtitleDocument(doc, "srt")),
    "1\n00:00:01,250 --> 00:00:03,000\nHello world\n\n2\n00:00:03,000 --> 1193:02:50,295\nSecond line\n\n");
  assert.equal(new TextDecoder().decode(serializeSubtitleDocument(doc, "webvtt")),
    "WEBVTT\n\n00:01.250 --> 00:03.000\nHello world\n\n00:03.000 --> 1193:02:50.295\nSecond line\n");
});
