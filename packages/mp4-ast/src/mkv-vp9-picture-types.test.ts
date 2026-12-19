import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseMkv, probeMkv } from "./containers/mkv.js";
import { buildProbeResultFromDoc } from "./mp4.js";
import { MediaBudgetTracker } from "./types.js";

// Recorded FFprobe 5.1.4 (@ffmpeg/core 0.12.10) frame picture types.
const cases = [
  ["vp9-stereo", "IPPPP", 200, 32, 24],
  ["vp9-hdr", "IPPPP", 200, 32, 24],
  ["vp9-alpha", "IP", 500, 16, 16],
  ["dash-vp9", "IPPPPPPPIPPPPPPP", 125, 64, 48],
  ["dash-vp9-profile2-10", "I", 200, 32, 24],
  ["dash-vp9-profile3-12", "I", 200, 32, 24]
] as const;

for (const [name, types, duration, width, height] of cases) {
  it(`reads VP9 picture semantics without decoding ${name}`, () => {
    const bytes = readFileSync(new URL(`./fixtures/${name}.webm`, import.meta.url));
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 4194304, maxCpuMs: 1000 });
    const probe = probeMkv(bytes, { showFrames: true, showPackets: true, budget });
    assert.deepEqual(probe.frames?.map(frame => ({
      pict_type: frame.pict_type, key_frame: frame.key_frame,
      interlaced_frame: frame.interlaced_frame, top_field_first: frame.top_field_first,
      pts: frame.pts, pkt_duration: frame.pkt_duration, width: frame.width, height: frame.height
    })), [...types].map((pict_type, index) => ({
      pict_type, key_frame: Number(pict_type === "I"), interlaced_frame: 0, top_field_first: 0,
      pts: index * duration, pkt_duration: duration, width, height
    })));
    assert.equal(probe.packets?.length, types.length);
    assert.deepEqual(probe.packets, probeMkv(bytes, { showPackets: true }).packets);
    assert.deepEqual(probe.streams, probeMkv(bytes).streams);
    assert.equal(budget.getStats().decodedFrames, 0);
    assert.equal(probeMkv(bytes).frames, undefined);
  });
}

it("uses VP9 headers even when every alpha packet is marked as a keyframe", () => {
  const bytes = readFileSync(new URL("./fixtures/vp9-alpha.webm", import.meta.url));
  const doc = parseMkv(bytes);
  const tracks = doc.tracks.map(track => ({ ...track,
    samples: track.samples.map(sample => ({ ...sample, isKeyframe: true })) }));
  const probe = buildProbeResultFromDoc({ ...doc, tracks }, bytes.length, "input.webm", { showFrames: true });
  assert.deepEqual(probe.frames?.map(frame => [frame.pict_type, frame.key_frame]), [["I", 1], ["P", 0]]);
});

// VP9 uncompressed-header syntax: profile 3 adds a reserved bit; invisible
// inter frames carry intra_only. show_existing_frame has no new picture type.
for (const [header, expected] of [
  [[0x82], ["I", 1]], [[0xa2], ["I", 1]], [[0x92], ["I", 1]], [[0xb1, 0], ["I", 1]],
  [[0x86], ["P", 0]], [[0xb3, 0], ["P", 0]],
  [[0x84, 0x80], ["I", 0]], [[0xb2, 0x40], ["I", 0]],
  [[], [undefined, 0]], [[0], [undefined, 0]], [[0xb9, 0], [undefined, 0]],
  [[0xb1], [undefined, 0]], [[0x84], [undefined, 0]], [[0x88], [undefined, 0]]
] as const) {
  it(`handles VP9 header ${header.map(byte => byte.toString(16)).join(" ") || "empty"}`, () => {
    const bytes = readFileSync(new URL("./fixtures/vp9-alpha.webm", import.meta.url));
    const doc = parseMkv(bytes);
    const track = doc.tracks[0]!;
    const data = Uint8Array.from(header);
    const tracks = [{ ...track, samples: [{ ...track.samples[0]!, data, size: data.length, isKeyframe: false }] }];
    const probe = buildProbeResultFromDoc({ ...doc, tracks }, bytes.length, "input.webm", { showFrames: true });
    assert.deepEqual(probe.frames?.map(frame => [frame.pict_type, frame.key_frame]), [expected]);
  });
}
