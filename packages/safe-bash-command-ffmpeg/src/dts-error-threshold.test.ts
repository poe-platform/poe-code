import assert from "node:assert/strict";
import { it } from "node:test";
import type { CommandContext } from "safe-bash-contracts/command";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";

// FFmpeg 7.0.2-static records both continuous 8x8 YUV420P frames unchanged.
// This fixture establishes option acceptance, not timestamp discontinuity repair.
const input = Uint8Array.from({ length: 192 }, (_, i) => i % 96);
const args = ["-y", "-f", "rawvideo", "-video_size", "8x8", "-pixel_format", "yuv420p",
  "-framerate", "2", "-i", "/in", "-f", "rawvideo", "/out"];

async function run(flags = ["-dts_error_threshold", "5"], limits: FfmpegCommandsOptions["limits"] = {},
  overrides: Partial<CommandContext> = {}) {
  const files = new Map([["/in", input]]);
  let stderr = "", stdout = "";
  const result = await executeWithFiles(createFfmpegCommand({ limits: {
    maxOutputBytes: 131072, maxMemoryBytes: 8388608, maxCpuMs: 2000, ...limits
  } }), {
    command: "ffmpeg", args: [...flags, ...args], cwd: "/", env: {},
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, ...overrides
  }, files);
  assert.deepEqual(files.get("/in"), input);
  return { ...result, stderr, stdout, output: files.get("/out") };
}

it("accepts the recorded DTS error threshold without dropping continuous rawvideo frames", async () => {
  const result = await run();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.deepEqual(result.output, input);
});

it("accepts a global DTS error threshold after the output", async () => {
  const result = await run([], {}, { args: [...args, "-dts_error_threshold", "5"] });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, input);
});

for (const value of ["", "bad", "5seconds", "Infinity", "1e39"]) {
  it(`rejects invalid DTS error threshold ${JSON.stringify(value)} before output`, async () => {
    const result = await run(["-dts_error_threshold", value]);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("dts_error_threshold"), result.stderr);
    assert.equal(result.output, undefined);
  });
}

it("rejects a missing DTS error threshold", async () => {
  const result = await run([], {}, { args: ["-dts_error_threshold"] });
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("dts_error_threshold"), result.stderr);
});

for (const limit of ["maxMemoryBytes", "maxOutputBytes"] as const) {
  it(`retains ${limit} with a DTS error threshold`, async () => {
    const result = await run(undefined, { [limit]: 191 });
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(limit), result.stderr);
    assert.equal(result.output, undefined);
  });
}

it("preserves caller cancellation and CPU budget errors", async () => {
  const reason = new Error("stop conversion");
  for (const overrides of [{ signal: AbortSignal.abort(reason) }, { checkBudget() { throw reason; } }]) {
    await assert.rejects(run(undefined, undefined, overrides), error => error === reason);
  }
});
