import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseMkv, serializeMkv } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

for (const [codec, fixture, duration] of [
  ["vp8", "vp8-field-normal.mkv", 500],
  ["vp9", "avi-vp9.webm", 100]
] as const) {
  const document = parseMkv(readFileSync(new URL(`./fixtures/mp4-ast/${fixture}`, import.meta.url)));
  const track = document.tracks[0]!;
  // Reuse real encoded packets with a compact two-frame timeline.
  const input = Buffer.from(serializeMkv({ ...document, duration: duration * 2, durationSeconds: duration * 2 / 1000,
    tracks: [{ ...track, duration: duration * 2, defaultDurationNs: duration * 1_000_000,
      samples: track.samples.slice(0, 2).map((sample, index) => ({
        ...sample, pts: index * duration, dts: index * duration, duration
      })) }] }));
  for (const limit of [undefined, 1, 2, 3]) {
    it(`writes the retained ${codec} WebM duration with frame limit ${limit ?? "unlimited"}`, async () => {
      const volume = Volume.fromJSON({ "/in.webm": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-i", "/in.webm", "-map", "0:v:0",
          ...(limit === undefined ? [] : ["-frames:v", String(limit)]), "-c", "copy", "-f", "webm", "/out.webm"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      const output = parseMkv(volume.readFileSync("/out.webm") as Buffer);
      const count = Math.min(limit ?? 2, 2);
      assert.equal(output.durationSeconds, count * duration / 1000);
      assert.equal(output.tracks.length, 1);
      assert.equal(output.tracks[0]!.codecDescriptions[0]!.codecName, codec);
      assert.equal(output.tracks[0]!.defaultDurationNs, duration * 1_000_000);
      assert.deepEqual(output.tracks[0]!.samples.map(sample => [sample.pts, sample.duration, sample.data]),
        parseMkv(input).tracks[0]!.samples.slice(0, count).map(sample => [sample.pts, sample.duration, sample.data]));
    });
  }
  it(`writes the retained ${codec} WebM duration through synchronous copy`, () => {
    const volume = Volume.fromJSON({ "/in.webm": input });
    assert.equal(evalSyncFfmpeg(["-i", "/in.webm", "-frames:v", "1", "-c", "copy", "/out.webm"], undefined,
      path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
      (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
    assert.equal(parseMkv(volume.readFileSync("/out.webm") as Buffer).durationSeconds, duration / 1000);
  });
  if (codec === "vp8") {
    it("preserves a mapped subtitle endpoint beyond the copied video frame cap", async () => {
      const volume = Volume.fromJSON({ "/in.webm": input,
        "/in.srt": "1\n00:00:00,000 --> 00:00:00,750\nCaption\n" });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-i", "/in.webm", "-i", "/in.srt", "-map", "0:v", "-map", "1:s",
          "-frames:v", "1", "-c:v", "copy", "-c:s", "webvtt", "/out.webm"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      const output = parseMkv(volume.readFileSync("/out.webm") as Buffer);
      assert.equal(output.durationSeconds, 0.75);
      assert.deepEqual(output.tracks.map(track => track.samples.map(sample => [sample.pts, sample.duration])),
        [[[0, 500]], [[0, 750]]]);
    });
  }
}
