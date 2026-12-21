import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { hdcdAudio } from "./audio-hdcd.js";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 output for ordinary, unencoded stereo PCM16.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/hdcd-analysis-pe.json.gz", import.meta.url))).toString()) as {
  frames: number; inputHex: string; expectedHex: string;
}[];

async function run(input: Buffer, filter = "hdcd=disable_autoconvert=1:analyze_mode=pe:force_pe=1", options?: FfmpegCommandsOptions) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: ["-v", "error", "-y", "-f", "s16le", "-ar", "44100", "-ac", "2", "-i", "/in",
      "-af", filter, "-c:a", "pcm_s32le", "-f", "s32le", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, output: volume.readFileSync("/out") };
}

for (const fixture of cases) {
  it(`renders HDCD peak extension analysis for all ${fixture.frames} stereo frames`, async () => {
    const actual = await run(Buffer.from(fixture.inputHex, "hex"));
    assert.equal(actual.result.exitCode, 0, actual.stderr);
    assert.deepEqual(actual.output, Buffer.from(fixture.expectedHex, "hex"));
  });
}

it("retains analysis phase across short audio frames and a partial final block", async () => {
  const fixture = cases[0]!;
  const actual = await run(Buffer.from(fixture.inputHex, "hex").subarray(0, 1025 * 4),
    "asetnsamples=n=127:p=0,hdcd=analyze_mode=2:force_pe=true");
  assert.equal(actual.result.exitCode, 0, actual.stderr);
  assert.deepEqual(actual.output, Buffer.from(fixture.expectedHex, "hex").subarray(0, 1025 * 8));
});

it("keeps analysis in place and stops within bounded sample blocks", async t => {
  for (const failure of ["cpu", "cancel"] as const) {
    const channel = new Float32Array(8192).fill(0.75);
    const controller = new AbortController();
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 0 });
    const reason = new Error(`stop HDCD analysis ${failure}`);
    let checks = 0;
    t.mock.method(budget, "checkCpu", () => {
      if (++checks === 2) {
        if (failure === "cpu") throw reason;
        controller.abort(reason);
      }
    });
    await assert.rejects(hdcdAudio([channel, new Float32Array(0)], 44100,
      "analyze_mode=pe:force_pe=1", "s16", budget, controller.signal), error => error === reason);
    assert.notEqual(channel[0], 0.75);
    assert.equal(channel[2048], 0.75, "stops before processing the third block");
    assert.equal(checks, 2);
    assert.equal(budget.getStats().peakMemoryBytes, 0);
  }
});
