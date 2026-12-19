import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createSyntheticMp4, MediaBudgetTracker, parseMp4 } from "@poe-code/mp4-ast";
import { filterBitstream } from "./bitstream.js";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const video = new Uint8Array(readFileSync(new URL("./fixtures/gray-encode.mp4", import.meta.url)));
const audio = createSyntheticMp4({ width: 16, height: 16, fps: 4, frameCount: 4, includeAudio: true });

// FFmpeg n7.0.2 noise.c binds tb to the stream time base and pts to packet ticks.
// The gray fixture's recorded reference selections retain only packet zero.
for (const [type, input, timescale, expression, retained] of [
  ["video", video, 16384, "eq(tb*16384,1)*eq(n,1)", [0]],
  ["video", video, 16384, "gte(pts*tb,0.5)", [0]],
  ["video", video, 16384, "eq(n,1)", [0]],
  ["audio", audio, 44100, "eq(tb*44100,1)*gte(n,2)", [0, 1]]
] as const) {
  const filter = `noise=drop='${expression}'`;
  const original = parseMp4(input);
  const track = original.tracks.find(track => track.type === type)!;

  it(`uses the ${type} stream time base for ${expression} without copying packets`, () => {
    assert.equal(track.timescale, timescale);
    assert.notEqual(original.timescale, timescale);
    const before = structuredClone(original);
    const filtered = filterBitstream(original.tracks, filter, new MediaBudgetTracker(), type, original.timescale);
    for (const [index, source] of original.tracks.entries()) {
      const actual = filtered[index]!;
      if (source.type !== type) assert.equal(actual, source);
      else {
        assert.equal(actual.samples.length, retained.length);
        actual.samples.forEach((sample, n) => assert.equal(sample, source.samples[retained[n]!]));
      }
    }
    assert.deepEqual(original, before);
  });

  for (const sync of [false, true]) it(`copies ${type} packets selected by ${expression} (sync=${sync})`, async () => {
    const volume = Volume.fromJSON({ "/a.mp4": Buffer.from(input) });
    const args = ["-v", "error", ...(sync ? ["-y"] : []), "-i", "/a.mp4", "-c", "copy", type === "video" ? "-bsf:v" : "-bsf:a", filter, "/out.mp4"];
    if (sync) {
      assert.equal(evalSyncFfmpeg(args, undefined, path => volume.readFileSync(path) as Buffer,
        (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
    } else {
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
    }
    const output = parseMp4(volume.readFileSync("/out.mp4") as Buffer);
    for (const source of original.tracks) {
      const actual = output.tracks.find(track => track.type === source.type)!;
      const expected = source.type === type ? retained.map(n => source.samples[n]!) : source.samples;
      assert.equal(actual.timescale, source.timescale);
      const packets = (samples: typeof expected) => samples.map(({ data, pts, dts, duration }) => ({ data: Array.from(data), pts, dts, duration }));
      assert.deepEqual(packets(actual.samples), packets(expected));
    }
  });
}

it("rejects invalid time base expressions before replacing output in either API", async () => {
  const volume = Volume.fromJSON({ "/a.mp4": Buffer.from(video), "/out.mp4": "existing" });
  const args = ["-v", "error", "-y", "-i", "/a.mp4", "-c", "copy", "-bsf:v", "noise=drop='tb+unknown'", "/out.mp4"];
  assert.equal(evalSyncFfmpeg(args, undefined, path => volume.readFileSync(path) as Buffer,
    () => assert.fail("invalid expression must not write")), undefined);
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  }, volume);
  assert.notEqual(result.exitCode, 0);
  assert.equal(volume.readFileSync("/out.mp4", "utf8"), "existing");
});
