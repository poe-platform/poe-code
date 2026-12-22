import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 outcomes: input=all cannot choose among the formats
// offered by nullsrc/color. Explicit formats and fixed-format testsrc resolve it.
for (const [graph, succeeds] of [
  ["nullsrc=s=16x16:r=1:d=1,waveform=input=first", true],
  ["nullsrc=s=16x16:r=1:d=1,waveform=input=all", false],
  ["color=red:s=16x16:r=1:d=1,waveform=input=first", true],
  ["color=red:s=16x16:r=1:d=1,waveform=input=all", false],
  ["testsrc=s=16x16:r=1:d=1,waveform=input=first", true],
  ["testsrc=s=16x16:r=1:d=1,waveform=input=all", true],
  ["nullsrc=s=16x16:r=1:d=1,format=yuv444p,waveform=input=all", true],
  ["color=red:s=16x16:r=1:d=1,format=yuv444p,waveform=input=all", true]
] as const) {
  test(`bundled ffmpeg preserves waveform format negotiation: ${graph}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand({ limits: {
      memoryBytes: 64 * 1024 * 1024, maxOutputBytes: 65536, timeoutMs: 4000
    } }).execute({
      command: "ffmpeg",
      args: ["-v", "debug", "-f", "lavfi", "-i", graph, "-frames:v", "1", "-f", "null", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode === 0, succeeds, stderr);
    if (!succeeds) {
      assert.ok(stderr.includes("could not choose their formats: Parsed_waveform_1"), stderr);
      assert.ok(!stderr.includes("Output #0"), "rejects negotiation before processing output");
    }
    assert.ok(checks > 1);
    assert.ok(peak > 0 && peak <= 66 * 1024 * 1024, "bounds runtime and transfer buffers");
    assert.equal(reserved, 0);
  });
}

for (const cancel of [true, false]) {
  test(`bundled waveform negotiation honors ${cancel ? "cancellation" : "budget rejection"}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const controller = new AbortController(), reason = new Error("stop waveform negotiation");
    let stderr = "", negotiating = false, reserved = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand({ limits: {
      memoryBytes: 64 * 1024 * 1024, maxOutputBytes: 65536, timeoutMs: 4000
    } }).execute({
      command: "ffmpeg",
      args: ["-v", "debug", "-f", "lavfi", "-i", "nullsrc=s=16x16:r=1:d=1,waveform=input=all",
        "-frames:v", "1", "-f", "null", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes) {
        stderr += new TextDecoder().decode(bytes);
        if (stderr.includes("query_formats:")) {
          negotiating = true;
          if (cancel) controller.abort(reason);
        }
      } },
      checkBudget() { if (negotiating && !cancel) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.ok(negotiating, stderr);
    assert.equal(reserved, 0);
  });
}
