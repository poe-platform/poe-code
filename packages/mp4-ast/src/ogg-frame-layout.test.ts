import assert from "node:assert/strict";
import { it } from "node:test";
import { probeOggStreamMetadata } from "./containers/adapters.js";

for (const [codec, channels, channelMask, layout] of [
  ["vorbis", 2, 3, "stereo"],
  ["opus", 1, 4, "mono"],
  ["opus", 6, 63, "5.1"],
  ["opus", 1, 0, undefined],
  ["vorbis", 9, 0, undefined]
] as const) {
  it(`retains ${codec} frame mapping ${channelMask} without changing timing`, () => {
    const result = probeOggStreamMetadata({ codec, channels, channelMask, sampleRate: 48000,
      samples: 960, duration: 0.02, bitrate: 40000 }, 100, { showFrames: true });
    const frames = Array.from(result.frames!);
    assert.equal(frames.length, 1);
    assert.equal(result.streams[0]!.channel_layout, layout);
    assert.equal(frames[0]!.channel_layout, layout);
    assert.equal(frames[0]!.channels, channels);
    assert.equal(frames[0]!.pts, 0);
    assert.equal(frames[0]!.pkt_duration, 960);
    assert.equal(frames[0]!.pkt_duration_time, "0.020000");
  });
}
