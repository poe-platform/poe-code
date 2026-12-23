import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseMp4, serializeMp4 } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/timecode-clock.json" with { type: "json" };

function box(bytes: Buffer, ...path: string[]): Buffer {
  const [name, ...children] = path;
  for (let offset = 0; offset < bytes.length;) {
    const size = bytes.readUInt32BE(offset);
    assert.ok(size >= 8 && offset + size <= bytes.length);
    if (bytes.toString("ascii", offset + 4, offset + 8) === name) {
      const payload = bytes.subarray(offset + 8, offset + size);
      return children.length ? box(payload, ...children) : payload;
    }
    offset += size;
  }
  assert.fail(`Missing ${path.join("/")} box`);
}

// FFmpeg 7.0.2: four encoded H.264 frames, without filters, cuts or timecode.
for (const [rate, movieClock, videoClock, movieDuration, starts, spans] of [
  ["30000_1001", 100, 30000, 14, [0, 1001, 2002, 3003], [1001, 1001, 1001, 1001]],
  ["30000_1001", 30000, 30000, 4004, [0, 1001, 2002, 3003], [1001, 1001, 1001, 1001]],
  ["30000_1001", 100, 1000, 14, [0, 33, 67, 100], [33, 34, 33, 33]],
  ["30000_1001", 30000, 1000, 3990, [0, 33, 67, 100], [33, 34, 33, 33]],
  ["25_1", 100, 12800, 16, [0, 512, 1024, 1536], [512, 512, 512, 512]]
] as const) {
  it(`preserves ${rate} packet spans at movie ${movieClock}, video ${videoClock}`, async () => {
    const input = Buffer.from(cases.find(value => value.rate === rate)!.inputHex, "hex");
    const volume = Volume.fromJSON({ "/in.mp4": input });
    const args = ["-v", "error", "-y", "-i", "/in.mp4", "-map", "0:v", "-c:v", "copy",
      "-movie_timescale", String(movieClock), ...(videoClock === 1000 ? ["-video_track_timescale", "1000"] : []), "/out.mp4"];
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out.mp4") as Buffer;
    const movie = box(output, "moov", "mvhd");
    const media = box(output, "moov", "trak", "mdia", "mdhd");
    const edits = box(output, "moov", "trak", "edts", "elst");
    const timing = box(output, "moov", "trak", "mdia", "minf", "stbl", "stts");
    assert.equal(movie[0], 0);
    assert.equal(media[0], 0);
    assert.equal(edits[0], 0);
    assert.deepEqual([movie.readUInt32BE(12), movie.readUInt32BE(16)], [movieClock, movieDuration]);
    assert.deepEqual([media.readUInt32BE(12), media.readUInt32BE(16)], [videoClock, starts[3] + spans[3]]);
    assert.deepEqual([edits.readUInt32BE(4), edits.readUInt32BE(8), edits.readInt32BE(12)], [1, movieDuration, 0]);
    const deltas: number[] = [];
    for (let i = 0; i < timing.readUInt32BE(4); i++) {
      deltas.push(...Array<number>(timing.readUInt32BE(8 + i * 8)).fill(timing.readUInt32BE(12 + i * 8)));
    }
    let dts = 0;
    assert.deepEqual(deltas.map(delta => { const start = dts; dts += delta; return start; }), starts);
    assert.deepEqual(deltas, spans);
    const presentationEnd = edits.readUInt32BE(8) * videoClock / movieClock;
    assert.deepEqual(deltas.map((delta, i) => Math.min(delta, presentationEnd - starts[i]!)), spans);
    const track = parseMp4(output).tracks[0]!;
    assert.deepEqual(track.samples.map(sample => [sample.pts, sample.dts]), starts.map(start => [start, start]));
    assert.deepEqual(track.samples.map(sample => sample.data), parseMp4(input).tracks[0]!.samples.map(sample => sample.data));
    assert.deepEqual(volume.readFileSync("/in.mp4"), input);
    // One parity check covers the shared synchronous timing implementation.
    if (movieClock === 100 && videoClock === 1000) {
      const syncArgs = args.filter((arg, index) => arg !== "-map" && args[index - 1] !== "-map");
      assert.equal(evalSyncFfmpeg(syncArgs, undefined, path => volume.readFileSync(path) as Buffer,
        (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
      assert.deepEqual(volume.readFileSync("/out.mp4"), output);
    }
  });
}

for (const movieClock of [100, 30000]) {
  it(`retains an authored trim and empty edit at movie clock ${movieClock}`, async () => {
    const base = parseMp4(Buffer.from(cases.find(value => value.rate === "30000_1001")!.inputHex, "hex"));
    const input = serializeMp4({ ...base, duration: 100, durationSeconds: 0.1,
      tracks: base.tracks.map(track => ({ ...track, editList: [
        { segmentDuration: 20, mediaTime: -1, mediaRateInteger: 1, mediaRateFraction: 0 },
        { segmentDuration: 80, mediaTime: 500, mediaRateInteger: 1, mediaRateFraction: 0 }
      ] })) });
    const volume = Volume.fromJSON({ "/in.mp4": Buffer.from(input) });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: ["-y", "-copyts", "-i", "/in.mp4", "-c:v", "copy", "-movie_timescale", String(movieClock), "/out.mp4"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = parseMp4(volume.readFileSync("/out.mp4") as Buffer);
    assert.equal(output.duration, movieClock / 10);
    assert.deepEqual(output.tracks[0]!.editList?.map(edit => [edit.segmentDuration, edit.mediaTime]),
      [[movieClock / 50, -1], [movieClock * 0.08, 500]]);
    assert.deepEqual(output.tracks[0]!.samples.map(sample => sample.data), base.tracks[0]!.samples.map(sample => sample.data));
  });
}
