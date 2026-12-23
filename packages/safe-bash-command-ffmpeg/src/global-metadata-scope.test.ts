import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { mkvAst } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Native FFmpeg 7.0.2: FFV1 video and PCM audio with global and stream tags.
const input = readFileSync(new URL("./fixtures/metadata-map/global-scope.mkv", import.meta.url));
const original = mkvAst().parse(input);
const cases = [
  { name: "copy", options: [], title: "Session", languages: ["eng", "fra"], titles: ["Camera é", "Voice"] },
  ...["-1", "-1:g"].map(source => ({
    name: `global suppression from ${source}`, options: ["-map_metadata:g", source],
    title: undefined, languages: ["eng", "fra"], titles: ["Camera é", "Voice"]
  })),
  { name: "unqualified suppression", options: ["-map_metadata", "-1"],
    title: undefined, languages: ["und", "und"], titles: ["Camera é", "Voice"] },
  // Native FFmpeg 9.0.2: an unqualified input scope defaults to global metadata.
  { name: "stream suppression with implicit global source", options: ["-map_metadata:s", "-1"],
    title: undefined, languages: ["und", "und"], titles: [undefined, undefined] },
  { name: "stream-only suppression", options: ["-map_metadata:s", "-1:s"],
    title: "Session", languages: ["und", "und"], titles: [undefined, undefined] },
  { name: "global and stream suppression", options: ["-map_metadata:g", "-1", "-map_metadata:s", "-1"],
    title: undefined, languages: ["und", "und"], titles: [undefined, undefined] },
  { name: "global suppression after unqualified suppression", options: ["-map_metadata", "-1", "-map_metadata:g", "-1"],
    title: undefined, languages: ["und", "und"], titles: ["Camera é", "Voice"] },
  { name: "global copy after unqualified suppression", options: ["-map_metadata", "-1", "-map_metadata:g", "0"],
    title: "Session", languages: ["und", "und"], titles: ["Camera é", "Voice"] },
  { name: "explicit language override", options: ["-map_metadata:g", "-1", "-metadata:s:a:0", "language=deu"],
    title: undefined, languages: ["eng", "deu"], titles: ["Camera é", "Voice"] }
];

for (const sync of [false, true]) {
  for (const { name, options, title, languages, titles } of cases) {
    it(`preserves metadata scopes: ${name} (${sync ? "sync" : "async"})`, async () => {
      const volume = Volume.fromJSON({});
      volume.writeFileSync("/in.mkv", input);
      const args = ["-v", "error", "-y", "-i", "/in.mkv", ...(sync ? [] : ["-map", "0"]),
        "-c", "copy", ...options, "-f", "matroska", "/out.mkv"];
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
      const output = mkvAst().parse(volume.readFileSync("/out.mkv") as Buffer);
      assert.equal(output.metadata.title, title);
      assert.deepEqual(output.tracks.map(track => track.language), languages);
      assert.deepEqual(output.tracks.map(track => track.metadata?.title), titles);
      assert.deepEqual(output.tracks.map(track => track.samples.map(sample => sample.data)),
        original.tracks.map(track => track.samples.map(sample => sample.data)));
      assert.deepEqual(volume.readFileSync("/in.mkv"), input);
    });
  }
}
