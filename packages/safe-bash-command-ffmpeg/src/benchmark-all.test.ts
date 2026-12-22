import assert from "node:assert/strict";
import { it } from "node:test";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recording: two identical 8x8 yuv420p frames, unchanged output.
const input = Uint8Array.from({ length: 192 }, (_, i) => i % 96);
const args = ["-y", "-f", "rawvideo", "-video_size", "8x8", "-pixel_format", "yuv420p",
  "-framerate", "2", "-i", "/in", "-f", "rawvideo", "/out"];

async function run(flags: string[], options: FfmpegCommandsOptions = {}, signal = new AbortController().signal) {
  const files = new Map([["/in", input], ["/out", new TextEncoder().encode("KEEP")]]);
  let stderr = "";
  const result = await executeWithFiles(createFfmpegCommand(options), {
    command: "ffmpeg", args: [...args.slice(0, -1), ...flags, args.at(-1)!], cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, files);
  return { ...result, files, stderr };
}

it("reports measured decode and encode times for each raw frame without changing output", async () => {
  const result = await run(["-benchmark_all"], {
    limits: { maxOutputBytes: 131072, maxMemoryBytes: 8388608, maxCpuMs: 2000 }
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.files.get("/out"), input);
  const records = result.stderr.split("\n").filter(line => line.startsWith("bench:"));
  assert.equal(records.length, 4, result.stderr);
  assert.deepEqual(records.map(line => line.split(" ").filter(Boolean).slice(-2)), [
    ["decode_video", "0:0"], ["decode_video", "0:0"],
    ["encode_video", "0.0"], ["encode_video", "0.0"]
  ]);
  for (const record of records) {
    const fields = record.split(" ").filter(Boolean);
    assert.deepEqual([fields[2], fields[4], fields[6]], ["user", "sys", "real"]);
    for (const field of [fields[1], fields[3], fields[5]]) {
      const value = Number(field);
      assert.ok(Number.isSafeInteger(value) && value >= 0, record);
    }
  }
});

it("samples runtime clocks around each codec operation", async t => {
  let time = 0, cpu = 0;
  t.mock.method(performance, "now", () => time += 0.125);
  t.mock.method(process, "cpuUsage", () => ({ user: ++cpu * 3, system: cpu * 2 }));
  const result = await run(["-benchmark_all"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const records = result.stderr.split("\n").filter(line => line.startsWith("bench:"));
  assert.equal(records.length, 4);
  for (const record of records) {
    const fields = record.split(" ").filter(Boolean);
    assert.equal(Number(fields[1]), 3, record);
    assert.equal(Number(fields[3]), 2, record);
    assert.ok(Number(fields[5]) >= 125, record);
  }
});

for (const flags of [[], ["-benchmark_all", "-nobenchmark_all"], ["-benchmark_all", "-v", "error"],
  ["-benchmark_all", "-c:v", "copy"]]) {
  it(`omits stage records for ${JSON.stringify(flags)}`, async () => {
    const result = await run(flags);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.files.get("/out"), input);
    assert.equal(result.stderr.includes("bench:"), false, result.stderr);
  });
}

it("bounds cumulative stage diagnostics before publishing media", async () => {
  const result = await run(["-benchmark_all"], { limits: { maxOutputBytes: 192 } });
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("maxOutputBytes"), result.stderr);
  assert.equal(new TextDecoder().decode(result.files.get("/out")), "KEEP");
});

it("retains memory limits with stage timing enabled", async () => {
  const result = await run(["-benchmark_all"], { limits: { maxMemoryBytes: 256 } });
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("maxMemoryBytes"), result.stderr);
  assert.equal(new TextDecoder().decode(result.files.get("/out")), "KEEP");
});

it("preserves cancellation with stage timing enabled", async () => {
  const cancelled = new Error("cancel benchmark");
  await assert.rejects(run(["-benchmark_all"], {}, AbortSignal.abort(cancelled)), error => error === cancelled);
});
