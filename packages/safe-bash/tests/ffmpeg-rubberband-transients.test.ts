import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded 16 kHz stereo PCM16 bursts: 400 Hz left, 640 Hz right.
// The old FFmpeg 7 recordings lost roughly 2,000 tail frames. The maintained
// upstream runtime drains the full tempo-adjusted duration; those truncated
// counts and backend-specific samples are not the current output contract.
const bursts = gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-rubberband-bursts.s16le.gz", import.meta.url)));

for (const frames of [6144, 9216, 13312]) test(`bundled Rubber Band distinguishes transient modes for ${frames} frames`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = bursts.subarray(0, frames * 4);
  await writeFuseFile(fs, "/in", input);
  const onsets: Buffer[] = [];
  for (const mode of ["crisp", "mixed", "smooth"]) {
    let stderr = "", reserved = 0, peakReserved = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-y", "-f", "s16le", "-ar", "16000", "-ac", "2", "-i", "/in",
        "-af", `rubberband=tempo=1.1:pitch=1.25:transients=${mode}`, "-t", "0.9", "-frames:a", "64",
        "-bitexact", "-c:a", "pcm_s16le", "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peakReserved = Math.max(peakReserved, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length / 4, Math.round(frames / 1.1), `${mode}: full tempo-adjusted duration`);
    // Independent sinusoidal projections away from the onset and tail.
    for (const [channel, original, shifted] of [[0, 400, 500], [1, 640, 800]] as const) {
      const power = (frequency: number) => {
        let real = 0, imaginary = 0;
        for (let i = Math.floor(output.length / 16); i < Math.floor(output.length * 3 / 16); i++) {
          const sample = output.readInt16LE(i * 4 + channel * 2);
          const phase = 2 * Math.PI * frequency * i / 16000;
          real += sample * Math.cos(phase);
          imaginary += sample * Math.sin(phase);
        }
        return real * real + imaginary * imaginary;
      };
      assert.ok(power(shifted) > 100 * power(original), `${mode}: channel ${channel} retains the shifted tone`);
    }
    const onset = output.subarray(0, 2048 * 4);
    for (const previous of onsets) assert.notDeepEqual(onset, previous, `${mode}: distinct onset samples`);
    onsets.push(onset);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.ok(peakReserved > 0);
    assert.equal(reserved, 0);
  }
});

for (const mode of ["mixed", "smooth"]) for (const stop of ["cancel", "budget"]) {
  test(`bundled Rubber Band ${mode} stops on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", bursts);
    const controller = new AbortController();
    const reason = new Error(`stop ${mode}: ${stop}`);
    let writes = 0, reserved = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-stream_loop", "-1", "-f", "s16le", "-ar", "16000", "-ac", "2", "-i", "/in",
        "-af", `rubberband=tempo=1.1:pitch=1.25:transients=${mode}`, "-f", "s16le", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      stderr: { async write() {} },
      checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.equal(writes, 1);
    assert.equal(reserved, 0);
  });
}
