import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegLimits } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// One raw PCM frame and its recorded FFmpeg 7.0.2 ashowinfo output.
const fixture = JSON.parse(readFileSync(new URL("./fixtures/guess-layout-raw.json", import.meta.url), "utf8")) as {
  inputHex: string;
  frames: Record<string, string>;
};
const input = Buffer.from(fixture.inputHex, "hex");
const rawInput = ["-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in"];

async function run(before: string[], after: string[], limits: Partial<FfmpegLimits> = {}, signal = new AbortController().signal) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "keep" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({
    limits: { maxCpuMs: 1000, maxMemoryBytes: 1024 * 1024, maxInputBytes: 4096,
      maxOutputBytes: 4096, maxSamplesPerTrack: 1024, ...limits }
  }), {
    args: ["-y", "-v", "info", ...before, ...rawInput, ...after, "-f", "s16le", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, stderr, output: volume.readFileSync("/out") };
}

for (const graph of [false, true]) {
  for (const threshold of [undefined, "-1", "0", "1", "2"]) {
    it(`preserves raw PCM layout metadata at threshold ${threshold ?? "default"} (graph=${graph})`, async () => {
      const result = await run(threshold === undefined ? [] : ["-guess_layout_max", threshold],
        graph ? ["-filter_complex", "[0:a]ashowinfo[out]", "-map", "[out]"] : ["-af", "ashowinfo"]);
      assert.equal(result.exitCode, 0, result.stderr);
      const layout = threshold === undefined || Number(threshold) >= 2 ? "stereo" : "2 channels";
      assert.deepEqual(result.stderr.split("\n").filter(line => line.startsWith("[ashowinfo]")),
        [`[ashowinfo] ${fixture.frames[layout]}`]);
      assert.deepEqual(result.output, input);
    });
  }
}

it("preserves an explicit raw input layout when guessing is disabled", async () => {
  const result = await run(["-guess_layout_max", "0", "-ch_layout", "stereo"], ["-af", "ashowinfo"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stderr.includes(fixture.frames.stereo!), result.stderr);
  assert.deepEqual(result.output, input);
});

it("resets the guessing threshold before the next raw input", async () => {
  const result = await run(["-guess_layout_max", "0"], [...rawInput, "-map", "1:a", "-af", "ashowinfo"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stderr.includes(fixture.frames.stereo!), result.stderr);
  assert.deepEqual(result.output, input);
});

it("reports the named layout established by a filter after guessing is disabled", async () => {
  const result = await run(["-guess_layout_max", "0"], ["-af", "pan=stereo|c0=c0|c1=c1,ashowinfo"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stderr.includes(fixture.frames.stereo!), result.stderr);
  assert.deepEqual(result.output, input);
});

it("retains the memory limit when guessing is disabled", async () => {
  const result = await run(["-guess_layout_max", "0"], ["-af", "ashowinfo"], { maxMemoryBytes: 1 });
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("maxMemoryBytes"), result.stderr);
  assert.equal(result.output.toString(), "keep");
});

it("retains cancellation when guessing is disabled", async () => {
  const reason = new Error("cancel raw PCM input");
  await assert.rejects(run(["-guess_layout_max", "0"], ["-af", "ashowinfo"], {}, AbortSignal.abort(reason)),
    error => error === reason);
});
