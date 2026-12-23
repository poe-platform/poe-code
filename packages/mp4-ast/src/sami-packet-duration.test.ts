import assert from "node:assert/strict";
import { it } from "node:test";
import { samiAst } from "./containers/sami.js";
import { serializeSubtitleDocument } from "./containers/adapters.js";

for (const footer of ["</BODY></SAMI>", ""]) {
  it(`reports signed SAMI packet durations at ${footer ? "BODY end" : "EOF"} while retaining subtitle export timing`, () => {
    const bytes = new TextEncoder().encode(
      "<SAMI><BODY><SYNC Start=1000><P>Hello world<SYNC Start=3000><P>Second line" + footer
    );
    const plugin = samiAst();
    // Recorded FFprobe 7.0.2 packet timing: known first span, unknown final span.
    assert.deepEqual(plugin.probe(bytes, { showPackets: true }).packets!.map(
      ({ pts, pts_time, duration, duration_time }) => ({ pts, pts_time, duration, duration_time })
    ), [
      { pts: 1000, pts_time: "1.000000", duration: 2000, duration_time: "2.000000" },
      { pts: 3000, pts_time: "3.000000", duration: -1, duration_time: "-0.001000" }
    ]);
    const doc = plugin.parse(bytes);
    assert.equal(doc.tracks[0]!.samples.at(-1)!.duration, 0xffffffff);
    assert.equal(new TextDecoder().decode(serializeSubtitleDocument(doc, "srt")),
      "1\n00:00:01,000 --> 00:00:03,000\nHello world\n\n2\n00:00:03,000 --> 1193:02:50,295\nSecond line\n\n");
  });
}
