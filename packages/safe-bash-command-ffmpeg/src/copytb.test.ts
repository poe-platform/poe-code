import assert from "node:assert/strict";
import { it } from "node:test";
import type { CommandContext } from "safe-bash-contracts/command";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";

// FFmpeg 7.0.2-static preserves both 96-byte frames with -copytb 1.
// Raw output establishes admission and payload preservation, not container timestamps.
const input = Uint8Array.from({ length: 192 }, (_, i) => i % 96);
const args = ["-y", "-f", "rawvideo", "-video_size", "8x8", "-pixel_format", "yuv420p",
  "-framerate", "2", "-i", "/in", "-copytb", "1", "-c", "copy", "-f", "rawvideo", "/out"];

async function run(limits: FfmpegCommandsOptions["limits"] = {}, overrides: Partial<CommandContext> = {}) {
  const files = new Map([["/in", input]]);
  let stdout = "", stderr = "";
  const result = await executeWithFiles(createFfmpegCommand({ limits: {
    maxOutputBytes: 131072, maxMemoryBytes: 8388608, maxCpuMs: 2000, ...limits
  } }), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, ...overrides
  }, files);
  assert.deepEqual(files.get("/in"), input);
  return { ...result, stdout, stderr, output: files.get("/out") };
}

it("accepts demuxer time base selection and copies both rawvideo frames unchanged", async () => {
  const result = await run();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.deepEqual(result.output, input);
});

it("accepts global time base selection after the output", async () => {
  const result = await run({}, { args: [...args.slice(0, 11), ...args.slice(13), "-copytb", "1"] });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, input);
});

for (const value of ["", "bad", "1.5", "1seconds", "2147483648", "-2147483649"]) {
  it(`rejects invalid copy time base ${JSON.stringify(value)} before output`, async () => {
    const result = await run({}, { args: [...args.slice(0, 12), value, ...args.slice(13)] });
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("Invalid value for -copytb"), result.stderr);
    assert.equal(result.output, undefined);
  });
}

it("rejects a missing copy time base", async () => {
  const result = await run({}, { args: ["-copytb"] });
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("Invalid value for -copytb"), result.stderr);
});

for (const limit of ["maxMemoryBytes", "maxOutputBytes"] as const) {
  it(`retains ${limit} with demuxer time base selection`, async () => {
    const result = await run({ [limit]: 191 });
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(limit), result.stderr);
    assert.equal(result.output, undefined);
  });
}

it("preserves cancellation and caller CPU budget errors", async () => {
  const reason = new Error("stop stream copy");
  for (const overrides of [{ signal: AbortSignal.abort(reason) }, { checkBudget() { throw reason; } }]) {
    await assert.rejects(run({}, overrides), error => error === reason);
  }
});
