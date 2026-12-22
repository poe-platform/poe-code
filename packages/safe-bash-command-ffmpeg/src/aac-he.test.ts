import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseWav } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

// FFmpeg 7.0.2 recordings, shared with safe-bash-rust's audio-compat fixtures:
// ffmpeg -y -i INPUT -f f32le OUTPUT. HE-AAC tolerance: 3e-5; FLAC is exact.
const fixtures: Record<string, string> = JSON.parse(gunzipSync(
  readFileSync(new URL("./fixtures/aac-he.json.gz", import.meta.url))).toString());

for (const [input, reference] of [["he.aac", "he.f32"], ["he.m4a", "he-mp4.f32"], ["tone.flac", "tone.f32"]]) {
  for (const sync of [false, true]) {
    it(`converts ${input} to complete native float PCM (${sync ? "sync" : "async"})`, async () => {
      const volume = Volume.fromJSON({ "/in": Buffer.from(fixtures[input!]!, "base64") });
      const args = ["-y", "-i", "/in", "-f", "f32le", "/out"];
      if (sync) {
        assert.equal(evalSyncFfmpeg(args, undefined,
          path => volume.readFileSync(path) as Buffer,
          (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
      } else {
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          args, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        } as never, volume);
        assert.equal(result.exitCode, 0, stderr);
      }
      const actual = volume.readFileSync("/out") as Buffer;
      const expected = Buffer.from(fixtures[reference!]!, "base64");
      assert.equal(actual.length, expected.length);
      if (input === "tone.flac") assert.deepEqual(actual, expected);
      else {
        assert.equal(actual.length, 8192 * 2 * 4);
        for (let i = 0; i < actual.length; i += 4) {
          assert.ok(Number.isFinite(actual.readFloatLE(i)));
          assert.ok(Math.abs(actual.readFloatLE(i) - expected.readFloatLE(i)) < 3e-5, `sample ${i / 4}`);
        }
        if (sync) {
          assert.equal(evalSyncFfmpeg(["-y", "-i", "/in", "-c:a", "pcm_f32le", "/out.wav"], undefined,
            path => volume.readFileSync(path) as Buffer,
            (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
          const audio = parseWav(volume.readFileSync("/out.wav") as Buffer).tracks[0]!.decodedAudio!;
          assert.equal(audio.sampleRate, 44100);
          assert.equal(audio.channels, 2);
          assert.equal(audio.channelData[0]!.length, 8192);
        }
      }
    });
  }
}

for (const [input, reference] of [["he.aac", "he.f32"], ["he.m4a", "he-mp4.f32"]] as const) {
  it(`trims ${input} in seconds at the decoded output rate`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(fixtures[input]!, "base64") });
    const start = 441;
    const count = 882;
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-y", "-i", "/in", "-ss", "0.01", "-t", "0.02", "-f", "f32le", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    const actual = volume.readFileSync("/out") as Buffer;
    const expected = Buffer.from(fixtures[reference]!, "base64").subarray(start * 2 * 4, (start + count) * 2 * 4);
    assert.equal(actual.length, expected.length);
    for (let i = 0; i < actual.length; i += 4) {
      assert.ok(Number.isFinite(actual.readFloatLE(i)));
      assert.ok(Math.abs(actual.readFloatLE(i) - expected.readFloatLE(i)) < 3e-5, `sample ${i / 4}`);
    }
  });
}
