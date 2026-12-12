import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseMkv, parseMp4, serializeMp4 } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

// Expected flags were verified with FFprobe n9.0.2-39-g7adfbe40dc.
it("preserves MP4 audio defaults and the cleared-disposition fallback", async () => {
  const input = parseMkv(readFileSync(new URL("./fixtures/accessibility-audio.mkv", import.meta.url)));
  assert.notDeepEqual(input.tracks[0]!.samples[0]!.data, input.tracks[1]!.samples[0]!.data);
  const bytes = serializeMp4({ ...input, tracks: input.tracks.map((track, index) => ({ ...track, enabled: index === 0, language: index === 0 ? "eng" : "fra" })) });
  for (const [options, expected] of [
    [["-disposition:a:0", "0", "-disposition:a:1", "default"], [0, 1]],
    [["-disposition:a:0", "-default", "-disposition:a:1", "+default"], [0, 1]],
    [["-disposition", "0", "-disposition:1", "1"], [0, 1]],
    [["-disposition:a:0", "0", "-disposition:m:language:fra", "default"], [0, 1]],
    [["-disposition:a:0", "0", "-disposition:a:m:language:fra", "default"], [0, 1]],
    [["-disposition:a", "0"], [1, 0]],
    [["-disposition:a", "-default"], [1, 0]],
  ] as const) {
    const volume = Volume.fromJSON({});
    volume.writeFileSync("/in.mp4", bytes);
    const args = ["-y", "-i", "/in.mp4", "-map", "0:a", "-c", "copy", ...options, "/out.mp4"];
    assert.equal(evalSyncFfmpeg(args, undefined,
      path => volume.existsSync(path) ? new Uint8Array(volume.readFileSync(path) as Uint8Array) : undefined,
      (path, data) => { volume.writeFileSync(path, data); return true; }), undefined);
    const errors: Uint8Array[] = [];
    const result = await executeWithVolume(createFfmpegCommand(), {
      args, cwd: "/", env: {}, signal: new AbortController().signal,

      stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(data: Uint8Array) { errors.push(data); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    const output = volume.readFileSync("/out.mp4") as Buffer;
    const actual = parseMp4(output);
    assert.deepEqual(actual.tracks.map(track => Number(track.enabled)), expected);
    assert.deepEqual(actual.tracks.map(track => track.language), ["eng", "fra"]);
    assert.deepEqual(actual.tracks.map(track => track.samples.map(sample => sample.data)), input.tracks.map(track => track.samples.map(sample => sample.data)));
  }
});
