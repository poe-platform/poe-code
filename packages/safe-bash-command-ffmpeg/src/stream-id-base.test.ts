import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createSyntheticMp4, parseMp4, serializeMp4 } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Native FFmpeg interprets stream IDs as signed C base-zero integers:
// MOV video ID 7 / audio ID 11 => 013 selects audio, 011 matches nothing.
const doc = parseMp4(createSyntheticMp4({ width: 16, height: 16, frameCount: 1, includeAudio: true }));
const tracks = doc.tracks.map(track => ({ ...track,
  id: track.type === "video" ? 7 : 11, language: track.type === "video" ? "eng" : "fra"
}));
const input = serializeMp4({ ...doc, tracks });

for (const prefix of ["i:", "#"]) {
  for (const [id, type] of [
    ["013", "audio"], ["011", undefined], ["11", "audio"], ["0xb", "audio"],
    ["+11", "audio"], ["+013", "audio"], ["+0xB", "audio"], ["07", "video"],
    ["08", undefined], ["0b11", undefined], ["-013", undefined]
  ] as const) {
    it(`maps ${prefix}${id} using the stream ID integer base`, async () => {
      const volume = Volume.fromJSON({ "/in.mov": Buffer.from(input) });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        command: "ffmpeg", args: ["-v", "error", "-i", "/in.mov", "-map", `0:${prefix}${id}`, "-c", "copy", "/out.mp4"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, type ? 0 : 234, stderr);
      if (!type) {
        assert.equal(volume.existsSync("/out.mp4"), false);
        return;
      }
      const output = parseMp4(volume.readFileSync("/out.mp4") as Buffer);
      const expected = parseMp4(Buffer.from(input)).tracks.find(track => track.type === type)!;
      assert.deepEqual(output.tracks.map(track => [track.type, track.language]), [[type, expected.language]]);
      assert.deepEqual(output.tracks[0]!.samples.map(sample => sample.data), expected.samples.map(sample => sample.data));
    });
  }
}

for (const maps of [["0:a:i:013"], ["0:a:#013"], ["0", "-0:#07"], ["0:a:i:11"], ["0:a:0"]]) {
  it(`preserves scoped IDs, exclusion and ordinal maps: ${maps.join(" ")}`, async () => {
    const volume = Volume.fromJSON({ "/in.mov": Buffer.from(input) });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: ["-i", "/in.mov", ...maps.flatMap(map => ["-map", map]), "-c", "copy", "/out.mp4"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(parseMp4(volume.readFileSync("/out.mp4") as Buffer).tracks.map(track => [track.type, track.language]), [["audio", "fra"]]);
  });
}
