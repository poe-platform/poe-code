import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import type { CommandContext } from "safe-bash-contracts/command";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume, observeFiles } from "./test-filesystem.test.js";

const input = Buffer.from(Array.from({ length: 192 }, (_, index) => index % 96));
// Recorded FFmpeg 7.0.2-static rows for two 8x8 YUV420P frames at 2 fps.
const rows = "0 0 0 0\n0 0 1 0.5\n";

async function run(args: string[] = [], options: FfmpegCommandsOptions = {},
  context: Partial<Omit<CommandContext, "fs">> = {}, configure?: Parameters<typeof executeWithVolume>[3]) {
  const volume = Volume.fromJSON({ "/in": input, "/side": "old statistics\n" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg",
    args: ["-y", "-f", "rawvideo", "-video_size", "8x8", "-pixel_format", "yuv420p",
      "-framerate", "2", "-i", "/in", "-stats_mux_pre", "/side", ...args, "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...context
  }, volume, configure);
  return { ...result, volume, stderr };
}

it("writes pre-muxing rows and preserves the recorded media bytes", async () => {
  const result = await run([], { limits: { maxOutputBytes: 131072, maxMemoryBytes: 8388608, maxCpuMs: 2000 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.volume.readFileSync("/out"), input);
  assert.equal(result.volume.readFileSync("/side", "utf8"), rows);
});

it("records filtered packet timestamps after output timestamp offsets", async () => {
  const result = await run(["-vf", "setpts=PTS*2", "-fps_mode", "passthrough", "-output_ts_offset", "5"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.volume.readFileSync("/side", "utf8"), "0 0 0 5\n0 0 1 6\n");
});

it("scopes statistics to the selected output and honors frame limits", async () => {
  const result = await run(["-frames:v", "1", "-f", "rawvideo", "/first"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.volume.readFileSync("/side", "utf8"), "0 0 0 0\n");
  assert.equal(result.volume.statSync("/first").size, 96);
  assert.deepEqual(result.volume.readFileSync("/out"), input);
});

it("appends shared destinations with the output index and a fresh frame counter", async () => {
  const result = await run(["-frames:v", "1", "-f", "rawvideo", "/first", "-stats_mux_pre", "side"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.volume.readFileSync("/side", "utf8"), "0 0 0 0\n1 0 0 0\n1 0 1 0.5\n");
});

it("records copied packets without decoding", async () => {
  const result = await run(["-c:v", "copy"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.volume.readFileSync("/side", "utf8"), rows);
  assert.deepEqual(result.volume.readFileSync("/out"), input);
});

it("counts statistics and media against the output limit", async () => {
  const result = await run([], { limits: { maxOutputBytes: input.length } });
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("maxOutputBytes"), result.stderr);
});

it("reports virtual destination errors", async () => {
  const result = await run(["-stats_mux_pre", "/missing/side"]);
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("ENOENT"), result.stderr);
});

it("preserves cancellation and releases parent memory reservations", async () => {
  const controller = new AbortController();
  const reason = new Error("stop pre-muxing statistics");
  let reserved = 0;
  await assert.rejects(run([], {}, {
    signal: controller.signal,
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  }, memory => observeFiles(memory, { create(path) { if (path === "/side") controller.abort(reason); } })),
  error => error === reason);
  assert.equal(reserved, 0);
});

it("preserves parent CPU budget failures", async () => {
  const reason = new Error("CPU budget exhausted");
  let writingStats = false;
  await assert.rejects(run([], {}, {
    checkBudget() { if (writingStats) throw reason; }
  }, memory => observeFiles(memory, { create(path) { if (path === "/side") writingStats = true; } })),
  error => error === reason);
  assert.equal(writingStats, true);
});

it("rejects a missing statistics filename", async () => {
  const result = await run([], {}, { args: ["-stats_mux_pre"] });
  assert.equal(result.exitCode, 234);
  assert.ok(result.stderr.includes("Missing argument"), result.stderr);
});

it("writes an empty statistics file when no packets reach the muxer", async () => {
  const result = await run(["-frames:v", "0"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.volume.readFileSync("/side", "utf8"), "");
  assert.equal(result.volume.statSync("/out").size, 0);
});

it("keeps encoder statistics and muxer statistics at their own pipeline points", async () => {
  const result = await run(["-vstats_file", "/vstats", "-output_ts_offset", "5"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.volume.readFileSync("/side", "utf8"), "0 0 0 5\n0 0 1 5.5\n");
  assert.ok(String(result.volume.readFileSync("/vstats", "utf8")).includes("time= 0.500"));
  assert.deepEqual(result.volume.readFileSync("/out"), input);
});
