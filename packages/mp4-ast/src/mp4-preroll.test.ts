import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseMp4, probeMp4, probeMp4Source, serializeMp4 } from "./index.js";

// Generated color=c=yellow:s=32x24:r=10:d=1, stream-copied with -ss 0.2 -t 0.3.
// Recorded native ffprobe: five encoded packets, three displayed frames at 0, .1, .2.
const fixture = readFileSync(new URL("./fixtures/h264-preroll.mp4", import.meta.url));

for (const mode of ["trim", "untrimmed", "delay", "shorter"]) {
  it(`separates retained packets from visible MP4 frames: ${mode}`, async () => {
    const doc = parseMp4(fixture), track = doc.tracks[0]!;
    const edit = track.editList![0]!;
    const bytes = mode === "trim" ? fixture : serializeMp4({ ...doc, tracks: [{ ...track,
      editList: mode === "untrimmed" ? [] : mode === "shorter"
        ? [{ ...edit, segmentDuration: doc.timescale / 5 }]
        : [{ segmentDuration: doc.timescale, mediaTime: -1, mediaRateInteger: 1, mediaRateFraction: 0 }, edit]
    }] });
    const probe = await probeMp4Source({ size: bytes.length, async read(offset, length) {
      return bytes.subarray(offset, offset + length);
    } }, { showFrames: true, showPackets: true, syncSamples() {
      const keys = new Set<number>();
      return { add(n: number) { keys.add(n); }, has(n: number) { return keys.has(n); } };
    } });
    const packets = [], frames = [], streams = [];
    for await (const packet of probe.packets!) packets.push(packet);
    for await (const frame of probe.frames!) frames.push(frame);
    for await (const stream of probe.streams) streams.push(stream);
    const times = mode === "untrimmed" ? [0, .1, .2, .3, .4]
      : mode === "delay" ? [1, 1.1, 1.2] : mode === "shorter" ? [0, .1] : [0, .1, .2];
    const resident = probeMp4(bytes, { showFrames: true, showPackets: true });
    assert.deepEqual(resident.frames!.map(frame => frame.pts_time), times.map(time => time.toFixed(6)));
    assert.equal(resident.streams[0]!.nb_read_frames, String(times.length));
    assert.deepEqual(resident.packets!.map(packet => packet.pts_time), packets.map(packet => packet.pts_time));
    assert.equal(packets.length, 5);
    assert.equal(streams[0]!.nb_frames, "5");
    assert.equal(streams[0]!.nb_read_packets, "5");
    assert.equal(streams[0]!.nb_read_frames, String(times.length));
    assert.deepEqual(frames.map(frame => frame.pts_time), times.map(time => time.toFixed(6)));
    if (mode === "trim") assert.deepEqual(packets.map(packet => packet.pts_time),
      ["-0.200000", "-0.100000", "0.000000", "0.100000", "0.200000"]);
  });
}
