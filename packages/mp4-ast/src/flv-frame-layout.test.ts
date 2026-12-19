import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseFlv, probeFlv } from "./index.js";

// Recorded FFprobe 5.1.4 (@ffmpeg/core 0.12.10) audio rows from the retained corpus.
for (const [name, count, sample_fmt, sample_rate] of [
  ["aac-lc.flv", 88, "fltp", "44100"],
  ["mp3.flv", 78, "fltp", "44100"],
  ["g711-alaw.flv", 1, "s16", "8000"],
  ["g711-mulaw.flv", 1, "s16", "8000"]
] as const) {
  it(`retains the mono layout on every ${name} audio frame`, () => {
    const bytes = readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
    const limits = { maxInputBytes: bytes.length, maxMemoryBytes: 8 * 1024 * 1024, maxCpuMs: 1000 };
    const probe = probeFlv(bytes, { showFrames: true, showPackets: true, limits });
    const audio = parseFlv(bytes).tracks.find(track => track.type === "audio")!;
    const frames = probe.frames!.filter(frame => frame.media_type === "audio");
    assert.deepEqual(frames.map(({ sample_fmt, channels, channel_layout }) => ({ sample_fmt, channels, channel_layout })),
      Array.from({ length: count }, () => ({ sample_fmt, channels: 1, channel_layout: "mono" })));
    const stream = probe.streams.find(stream => stream.codec_type === "audio")!;
    assert.equal(stream.sample_rate, sample_rate);
    assert.equal(stream.channels, 1);
    assert.equal(stream.channel_layout, "mono");
    assert.equal(stream.time_base, "1/1000");
    assert.equal(probe.packets!.filter(packet => packet.codec_type === "audio").length, count);
    assert.deepEqual(frames.map(frame => [frame.pts, frame.pkt_dts, frame.pkt_duration]),
      audio.samples.map(sample => [sample.pts, sample.dts, sample.duration]));
    for (const frame of probe.frames!.filter(frame => frame.media_type === "video")) {
      assert.equal(frame.channel_layout, undefined);
    }
  });
}
