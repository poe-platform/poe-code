import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";

// FFmpeg 7.0.2-static recording: queue size 32 preserves both 8x8 YUV420P frames.
const input = Uint8Array.from({ length: 192 }, (_, i) => i % 96);
const inputArgs = ["-y", "-f", "rawvideo", "-video_size", "8x8", "-pixel_format", "yuv420p",
  "-framerate", "2", "-i", "/in"];

async function run(flags = ["-max_muxing_queue_size", "32"],
  limits: FfmpegCommandsOptions["limits"] = {}, overrides: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/out", new TextEncoder().encode("keep"));
    let stderr = "";
    const result = await createFfmpegCommand({ limits: {
      maxCpuMs: 2000, maxMemoryBytes: 8388608, maxOutputBytes: 131072, ...limits
    } }).execute({
      command: "ffmpeg", ...createCommandArguments([...inputArgs, ...flags, "-f", "rawvideo", "/out"]),
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, ...overrides
    });
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
    return { ...result, stderr, output: await readFuseFile(fs, "/out") };
  } finally { await fs.destroy(); }
}

it("accepts the recorded muxing queue size and preserves raw video bytes", async () => {
  const result = await run();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, input);
});

it("accepts per-stream queue sizes without preallocating the requested capacity", async () => {
  for (const option of ["-max_muxing_queue_size:v", "-max_muxing_queue_size:v:0", "-max_muxing_queue_size:0"]) {
    const result = await run([option, "2147483647"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, input);
  }
});

it("accepts a zero queue length when no startup packets need buffering", async () => {
  const result = await run(["-max_muxing_queue_size", "0"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, input);
});

it("rejects missing, invalid and out-of-range queue lengths before writing", async () => {
  for (const value of [undefined, "", "bad", "-1", "1.5", "Infinity", "2147483648"]) {
    const result = await run([], {}, createCommandArguments([
      ...inputArgs, "-max_muxing_queue_size", ...(value === undefined ? [] : [value]),
      ...(value === undefined ? [] : ["-f", "rawvideo", "/out"])
    ]));
    assert.notEqual(result.exitCode, 0, String(value));
    assert.ok(result.stderr.includes("max_muxing_queue_size"), result.stderr);
    assert.equal(new TextDecoder().decode(result.output), "keep");
  }
});

it("rejects input placement and invalid stream specifiers", async () => {
  for (const args of [
    ["-max_muxing_queue_size", "32", ...inputArgs, "-f", "rawvideo", "/out"],
    [...inputArgs, "-max_muxing_queue_size:invalid", "32", "-f", "rawvideo", "/out"]
  ]) {
    const result = await run([], {}, createCommandArguments(args));
    assert.notEqual(result.exitCode, 0);
    assert.equal(new TextDecoder().decode(result.output), "keep");
  }
});

it("retains configured input, memory and output limits", async () => {
  for (const limit of ["maxMemoryBytes", "maxInputBytes", "maxOutputBytes"] as const) {
    const result = await run(undefined, { [limit]: 1 });
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(limit === "maxInputBytes" ? "EFBIG" : limit), result.stderr);
    assert.equal(new TextDecoder().decode(result.output), "keep");
  }
});

it("preserves caller cancellation and CPU budget failures", async () => {
  const reason = new Error("caller stopped conversion");
  for (const overrides of [{ signal: AbortSignal.abort(reason) }, { checkBudget() { throw reason; } }]) {
    await assert.rejects(run(undefined, undefined, overrides), error => error === reason);
  }
  await assert.rejects(run(undefined, { maxCpuMs: -1 }), error =>
    error instanceof Error && error.message.includes("maxCpuMs"));
});
