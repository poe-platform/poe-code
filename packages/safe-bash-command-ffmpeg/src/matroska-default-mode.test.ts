import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseMkv, serializeMkv } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

const source = parseMkv(readFileSync(new URL("./fixtures/mp4-ast/track-dispositions.mkv", import.meta.url)));
const tracks = source.tracks.filter(track => track.type === "audio" || track.type === "subtitle").map((track, index) => ({
  ...track, disposition: { default: 0 }, metadata: { title: ["Alice", "Bob", "Captions"][index]! }
}));
const input = serializeMkv({ ...source, tracks });

// Flag expectations below were independently confirmed with
// FFmpeg n9.0.2-39-g7adfbe40dc-20261031; packet/title checks stay explicit.
for (const sync of [false, true]) {
  for (const [mode, explicit, expected] of [
    [undefined, false, [0, 0, 0]],
    ["passthrough", false, [0, 0, 0]],
    ["infer", false, [1, 0, 1]],
    ["infer_no_subs", false, [1, 0, 0]],
    ["infer_no_subs", true, [0, 1, 0]],
    ["invalid", false, []]
  ] as const) {
    it(`Matroska default_mode=${mode}, explicit=${explicit}, sync=${sync}`, async () => {
      const volume = Volume.fromJSON({});
      volume.writeFileSync("/in.mkv", input);
      const args = ["-y", "-i", "/in.mkv", ...(sync ? [] : ["-map", "0"]), "-c", "copy",
        "-disposition:a", "0", "-disposition:s", "0", ...(explicit ? ["-disposition:a:1", "default"] : []),
        ...(mode === undefined ? [] : ["-default_mode", mode]), "/out.mkv"];
      if (sync) {
        assert.equal(evalSyncFfmpeg(args, undefined, path => volume.readFileSync(path) as Buffer,
          (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), mode === "invalid" ? undefined : "");
      } else {
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          args, cwd: "/", env: {}, signal: new AbortController().signal,

          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        } as never, volume);
        assert.equal(result.exitCode === 0, mode !== "invalid", stderr);
      }
      if (mode === "invalid") { assert.equal(volume.existsSync("/out.mkv"), false); return; }
      const bytes = volume.readFileSync("/out.mkv") as Buffer;
      const actual = parseMkv(bytes).tracks;
      const selected = sync ? [tracks[0]!, ...tracks.filter(track => track.type === "subtitle")] : tracks;
      const defaults = sync ? [explicit ? 1 : expected[0], expected[2]] : expected;
      assert.deepEqual(actual.map(track => track.disposition?.default), defaults);
      assert.deepEqual(actual.map(track => track.metadata?.title), selected.map(track => track.metadata.title));
      assert.deepEqual(actual.map(track => track.samples.map(sample => Buffer.from(sample.data))),
        selected.map(track => track.samples.map(sample => Buffer.from(sample.data))));
    });
  }
}
