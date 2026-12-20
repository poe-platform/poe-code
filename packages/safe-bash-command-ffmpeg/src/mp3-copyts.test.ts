import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg gapless decode timing, independent of PCM rounding and hashes.
// The stereo fixture contains 1001 samples at 44100 Hz, encoded by FFmpeg WASM.
for (const [fixture, rate, channels, durations] of [
  ["gapless-copyts.mp3", 44100, 2, [47, 954]],
  ["filtered-tone.mp3", 8000, 1, [47, 576, 576, 576, 576, 576, 273]]
] as const) {
  for (const mode of ["copyts", "anull", "start_at_zero", "default"]) {
    it(`preserves gapless MP3 timestamps at ${rate} Hz with ${mode}`, async () => {
      const volume = Volume.fromJSON({
        "/in.mp3": readFileSync(new URL(`./fixtures/${fixture}`, import.meta.url))
      });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-y", ...(mode === "default" ? [] : ["-copyts"]),
          ...(mode === "start_at_zero" ? ["-start_at_zero"] : []), "-i", "/in.mp3",
          ...(mode === "anull" ? ["-af", "anull"] : []),
          "-c:a", "pcm_s16le", "-f", "framecrc", "/out"],
        command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      const rows = volume.readFileSync("/out", "utf8").toString().trim().split("\n")
        .filter(line => !line.startsWith("#"))
        .map(line => line.split(",").slice(1, 5).map(Number));
      let pts = mode === "copyts" || mode === "anull" ? 1105 : 0;
      assert.deepEqual(rows, durations.map(duration => {
        const row = [pts, pts, duration, duration * channels * 2];
        pts += duration;
        return row;
      }));
    });
  }
}
