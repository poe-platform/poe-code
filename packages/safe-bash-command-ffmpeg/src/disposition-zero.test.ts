import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseMkv, serializeMkv } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const input = readFileSync(new URL("./fixtures/accessibility-audio.mkv", import.meta.url));
const source = parseMkv(input);

// FFmpeg 5.1.4: signed zero leaves flags unchanged; unsigned zero clears them.
for (const selector of ["a:1", "1"]) {
  for (const [value, flags] of [
    ["+0", ["hearing_impaired"]],
    ["-0", ["hearing_impaired"]],
    ["0", []],
    ["default+0", ["default"]],
    ["+forced-0", ["forced", "hearing_impaired"]]
  ] as const) {
    it(`copies AAC packets with -disposition:${selector} ${value}`, async () => {
      const volume = Volume.fromJSON({ "/in.mkv": input });
      const errors: Uint8Array[] = [];
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-i", "/in.mkv", "-map", "0:a", "-c", "copy", `-disposition:${selector}`, value, "/out.mkv"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      const actual = parseMkv(volume.readFileSync("/out.mkv") as Buffer);
      assert.deepEqual(actual.tracks.map(track => Object.keys(track.disposition ?? {})
        .filter(name => track.disposition![name]).sort()), [["default"], flags]);
      assert.deepEqual(actual.tracks.map(track => track.samples.map(sample => sample.data)),
        source.tracks.map(track => track.samples.map(sample => sample.data)));
    });
  }
}

for (const [index, selector, value] of [[0, "a:0", "+0"], [1, "0", "-0"]] as const) {
  it(`preserves flags and AAC packets in synchronous copy with ${value}`, () => {
    const track = source.tracks[index]!;
    const volume = Volume.fromJSON({ "/in.mkv": Buffer.from(serializeMkv({ ...source, tracks: [track] })) });
    assert.equal(evalSyncFfmpeg(["-i", "/in.mkv", "-c", "copy", `-disposition:${selector}`, value, "/out.mkv"], undefined,
      path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
      (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
    const actual = parseMkv(volume.readFileSync("/out.mkv") as Buffer).tracks[0]!;
    assert.deepEqual(actual.disposition, track.disposition);
    assert.deepEqual(actual.samples.map(sample => sample.data), track.samples.map(sample => sample.data));
  });
}
