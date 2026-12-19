import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseMkv, probeMkv, serializeMkv } from "./containers/mkv.js";

// Recorded FFprobe 5.1.4 (@ffmpeg/core 0.12.10) rows, repeated for every packet.
for (const [file, channels, channel_layout, count] of [
  ["opus-padding-mono.webm", 1, "mono", 51],
  ["opus-padding-surround.webm", 6, "5.1", 51],
  ["opus-remux.mkv", 1, "mono", 38]
] as const) {
  it(`reports the Opus mapping for every ${file} frame`, () => {
    const bytes = readFileSync(new URL(`./fixtures/${file}`, import.meta.url));
    const probe = probeMkv(bytes, { showFrames: true });
    assert.deepEqual(probe.frames?.filter(frame => frame.media_type === "audio").map(({ sample_fmt, channels, channel_layout }) =>
      ({ sample_fmt, channels, channel_layout })),
    Array.from({ length: count }, () => ({ sample_fmt: "fltp", channels, channel_layout })));
    assert.equal(probe.streams.find(stream => stream.codec_type === "audio")!.channel_layout, channel_layout);
  });
}

for (const header of ["discrete", "missing", "truncated"] as const) {
  it(`does not infer an Opus surround layout from six channels with a ${header} header`, () => {
    const bytes = readFileSync(new URL("./fixtures/opus-padding-surround.webm", import.meta.url));
    const doc = parseMkv(bytes, { decodeAudio: false });
    const track = doc.tracks.find(track => track.type === "audio")!;
    const desc = track.codecDescriptions[0]!;
    const head = desc.extraData!.slice();
    head[18] = 255; // Family 255 has no defined speaker positions.
    const extraData = header === "missing" ? undefined : header === "truncated" ? head.subarray(0, 18) : head;
    const output = serializeMkv({ ...doc, tracks: [{ ...track,
      codecDescriptions: [{ ...desc, extraData }]
    }] }, { webm: true });
    const probe = probeMkv(output, { showFrames: true });
    assert.equal(probe.streams[0]!.channels, 6);
    assert.equal(probe.streams.find(stream => stream.codec_type === "audio")!.channel_layout, undefined);
    assert.equal(probe.frames!.length, 51);
    for (const frame of probe.frames!) assert.equal(frame.channel_layout, undefined);
  });
}
