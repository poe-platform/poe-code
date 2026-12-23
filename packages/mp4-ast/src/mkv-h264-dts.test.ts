import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseMkv, probeMkv, serializeMkv } from "./containers/mkv.js";
import { buildProbeResultFromDoc } from "./mp4.js";
import { MediaBudgetTracker } from "./types.js";

const bytes = readFileSync(new URL("./fixtures/h264-b-frames.mkv", import.meta.url));
// Recorded FFprobe 7.0.2: -show_packets -show_entries packet=pts,dts,duration,size -of json.
const expected = [
  { pts: 0, duration: 200, size: "1149" },
  { pts: 600, duration: 200, size: "87" },
  { pts: 200, dts: 0, duration: 200, size: "13" },
  { pts: 400, dts: 200, duration: 200, size: "41" },
  { pts: 800, dts: 400, duration: 200, size: "39" }
];

it("reports unknown initial H.264 packet DTS without changing Matroska demux order", () => {
  const budget = new MediaBudgetTracker({ maxFrames: 0, maxMemoryBytes: 8388608 });
  const probe = probeMkv(bytes, { showPackets: true, decodeFrames: false, decodeAudio: false, budget });
  const packets = probe.packets!;
  assert.deepEqual(packets.map(packet => Object.fromEntries(
    Object.entries(packet).filter(([key]) => ["pts", "dts", "duration", "size"].includes(key))
  )), expected);
  for (const packet of packets.slice(0, 2)) {
    assert.equal(Object.hasOwn(packet, "dts"), false);
    assert.equal(Object.hasOwn(packet, "dts_time"), false);
  }
  assert.deepEqual(packets.slice(2).map(packet => packet.dts_time), ["0.000000", "0.200000", "0.400000"]);
  assert.equal(budget.getStats().decodedFrames, 0);
});

it("derives DTS from shifted, irregular presentation times without mutating remux samples", () => {
  const source = parseMkv(bytes, { decodeFrames: false, decodeAudio: false });
  const track = source.tracks[0]!;
  const times = [-100, 850, 125, 400, 1200];
  const samples = track.samples.map((sample, index) => ({ ...sample, pts: times[index]!, dts: times[index]! }));
  const doc = { ...source, tracks: [{ ...track, samples }] };
  const before = serializeMkv(doc);
  const probe = buildProbeResultFromDoc(doc, bytes.length, "in.mkv", { showPackets: true });
  assert.deepEqual(probe.packets!.map(packet => packet.pts), times);
  assert.deepEqual(probe.packets!.map(packet => packet.dts), [undefined, undefined, -100, 125, 400]);
  assert.deepEqual(samples.map(sample => sample.dts), times);
  assert.deepEqual(serializeMkv(doc), before);
});

it("keeps PCM and non-reordered H.264 packet DTS equal to PTS", () => {
  const pcm = readFileSync(new URL("./fixtures/track-dispositions.mkv", import.meta.url));
  const source = parseMkv(bytes, { decodeFrames: false, decodeAudio: false });
  const track = source.tracks[0]!;
  const desc = track.codecDescriptions[0]!;
  // Recorded libx264 SPS with num_reorder_frames=0, also used by h264-reorder.test.ts.
  const sps = Buffer.from("Z2QACqyyCPYCIAAAAwAgAAADAoHiRMk=", "base64");
  const video = { ...track, codecDescriptions: [{ ...desc, avcC: { ...desc.avcC!, sps: [sps] } }],
    samples: track.samples.map((sample, i) => ({ ...sample, pts: i * 200, dts: i * 200 })) };
  const audio = parseMkv(pcm, { decodeAudio: false }).tracks.filter(track => track.type === "audio");
  const probe = buildProbeResultFromDoc({ ...source, tracks: [video, ...audio] }, pcm.length + bytes.length,
    "in.mkv", { showPackets: true });
  assert.ok(probe.packets!.some(packet => packet.codec_type === "audio"));
  for (const packet of probe.packets!) {
    assert.equal(packet.dts, packet.pts);
    assert.equal(packet.dts_time, packet.pts_time);
  }
});

it("charges the bounded reorder buffer to the probe memory limit", () => {
  const doc = parseMkv(bytes, { decodeFrames: false, decodeAudio: false });
  assert.throws(() => buildProbeResultFromDoc(doc, bytes.length, "in.mkv", {
    showPackets: true, budget: new MediaBudgetTracker({ maxMemoryBytes: 23 })
  }), { name: "MediaLimitExceededError" });
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 24 });
  assert.equal(buildProbeResultFromDoc(doc, bytes.length, "in.mkv", { showPackets: true, budget }).packets!.length, 5);
});
