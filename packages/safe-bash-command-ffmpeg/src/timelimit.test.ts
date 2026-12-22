import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createFfmpegCommand, evalSyncFfmpeg, type FfmpegCommandsOptions } from "./index.js";

// FFmpeg 7.0.2-static recording: two identical 8x8 YUV420P frames pass through unchanged.
const input = Uint8Array.from({ length: 192 }, (_, i) => i % 96);
const args = ["-y", "-f", "rawvideo", "-video_size", "8x8", "-pixel_format", "yuv420p",
  "-framerate", "2", "-i", "/in", "-f", "rawvideo", "/out"];

async function run(flags = ["-timelimit", "2"], limits: FfmpegCommandsOptions["limits"] = {},
  overrides: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/out", new TextEncoder().encode("keep"));
    let stderr = "";
    const result = await createFfmpegCommand({ limits: { maxCpuMs: 2000, maxMemoryBytes: 8388608,
      maxOutputBytes: 131072, ...limits } }).execute({
      command: "ffmpeg", ...createCommandArguments([...flags, ...args]), fs, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, ...overrides
    });
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
    return { ...result, stderr, output: await readFuseFile(fs, "/out") };
  } finally { await fs.destroy(); }
}

it("accepts the recorded two-second CPU limit and preserves raw video", async () => {
  const result = await run();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, input);
});

for (const value of ["", "bad", "-1", "1.5", "Infinity", "2147483648"]) {
  it(`rejects invalid timelimit ${JSON.stringify(value)} before writing`, async () => {
    const result = await run(["-timelimit", value]);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("timelimit"), result.stderr);
    assert.equal(new TextDecoder().decode(result.output), "keep");
  });
}

it("rejects a missing timelimit", async () => {
  const result = await run([], {}, createCommandArguments(["-timelimit"]));
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("timelimit"), result.stderr);
});

it("enforces the requested user CPU time", async t => {
  let user = 0;
  t.mock.method(process, "cpuUsage", () => ({ user: user += 1100000, system: 9000000 }));
  const result = await run();
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("-timelimit exceeded"), result.stderr);
  assert.equal(new TextDecoder().decode(result.output), "keep");
});

it("excludes system CPU time and uses the last global timelimit", async t => {
  let system = 0;
  t.mock.method(process, "cpuUsage", () => ({ user: 123, system: system += 3000000 }));
  const result = await run(["-timelimit", "0", "-timelimit", "2"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, input);
});

it("uses the portable elapsed clock when CPU accounting is unavailable", async t => {
  t.mock.property(process, "cpuUsage", undefined);
  let now = 0;
  t.mock.method(Date, "now", () => now += 1100);
  const result = await run(undefined, { maxCpuMs: 100000 });
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("-timelimit exceeded"), result.stderr);
});

it("retains a tighter host CPU limit", async () => {
  await assert.rejects(run(undefined, { maxCpuMs: -1 }), error =>
    error instanceof Error && error.message.includes("maxCpuMs"));
});

for (const limit of ["maxMemoryBytes", "maxInputBytes", "maxOutputBytes"] as const) {
  it(`retains a tighter ${limit}`, async () => {
    const result = await run(undefined, { [limit]: -1 });
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(limit === "maxInputBytes" ? "EFBIG" : limit), result.stderr);
    assert.equal(new TextDecoder().decode(result.output), "keep");
  });
}

it("preserves caller cancellation and CPU budget failures", async () => {
  const reason = new Error("caller stopped conversion");
  for (const overrides of [{ signal: AbortSignal.abort(reason) }, { checkBudget() { throw reason; } }]) {
    await assert.rejects(run(undefined, undefined, overrides), error => error === reason);
  }
});

it("keeps timelimit out of the synchronous fast path", () => {
  assert.equal(evalSyncFfmpeg(["-timelimit", "2", ...args], undefined, () => input,
    () => { assert.fail("CPU accounting must not be bypassed"); }), undefined);
});
