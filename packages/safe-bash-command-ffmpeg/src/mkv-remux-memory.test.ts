import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import type { CommandContext } from "safe-bash-contracts/command";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";

const input = readFileSync(new URL("./fixtures/mkv-remux-memory.mkv", import.meta.url));

async function run(limits: FfmpegCommandsOptions["limits"] = {}, context: Partial<CommandContext> = {}) {
  const files = new Map([["/mid.mkv", Uint8Array.from(input)]]);
  let stderr = "";
  const result = await executeWithFiles(createFfmpegCommand({ limits }), {
    command: "ffmpeg", args: ["-v", "error", "-y", "-i", "/mid.mkv", "-map", "0", "-c", "copy",
      "-video_track_timescale", "12000", "/out.mp4"], cwd: "/", env: {},
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...context
  }, files).catch(error => {
    assert.equal(files.has("/out.mp4"), false);
    assert.deepEqual(files.get("/mid.mkv"), Uint8Array.from(input));
    throw error;
  });
  assert.deepEqual(files.get("/mid.mkv"), Uint8Array.from(input));
  return { result, stderr, output: files.get("/out.mp4") };
}

for (const limits of [{ maxMemoryBytes: 1 }, { maxMemoryBytes: input.length * 2 },
  { maxInputBytes: 1 }, { maxOutputBytes: 1 }]) {
  it(`rejects Matroska-to-MP4 copy without publishing when ${JSON.stringify(limits)}`, async () => {
    const { result, stderr, output } = await run(limits);
    assert.equal(result.exitCode, 1, stderr);
    assert.ok(stderr.includes("maxInputBytes" in limits ? "EFBIG" : Object.keys(limits)[0]!), stderr);
    assert.equal(output, undefined);
  });
}

it("preserves exact MP4 bytes with a sufficient finite memory cap and releases caller reservations", async () => {
  const control = await run();
  assert.equal(control.result.exitCode, 0, control.stderr);
  assert.equal(control.output?.byteLength, 5747);
  let live = 0;
  const admitted = await run({ maxMemoryBytes: 64 * 1024 }, { memoryBudget: { reserve(bytes) {
    live += bytes;
    return () => { live -= bytes; };
  } } });
  assert.equal(admitted.result.exitCode, 0, admitted.stderr);
  assert.deepEqual(admitted.output, control.output);
  assert.equal(live, 0);
});

it("stops cancelled Matroska stream copy and releases admitted input", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel remux");
  let live = 0;
  await assert.rejects(run({}, { signal: controller.signal, memoryBudget: { reserve(bytes) {
    live += bytes;
    controller.abort(reason);
    return () => { live -= bytes; };
  } } }), error => error === reason);
  assert.equal(live, 0);
});

it("preserves the CPU limit failure before remux work", async () => {
  await assert.rejects(run({ maxCpuMs: -1 }), /maxCpuMs/);
});
