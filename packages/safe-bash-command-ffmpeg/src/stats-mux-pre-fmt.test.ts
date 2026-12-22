import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const input = Buffer.from(Array.from({ length: 192 }, (_, index) => index % 96));

async function run(args: string[], options: FfmpegCommandsOptions = {}) {
  const volume = Volume.fromJSON({ "/in": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg",
    args: ["-y", "-f", "rawvideo", "-video_size", "8x8", "-pixel_format", "yuv420p",
      "-framerate", "2", "-i", "/in", ...args, "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { ...result, volume, stderr };
}

for (const args of [
  ["-stats_mux_pre", "/side", "-stats_mux_pre_fmt", "{n}@{pts}"],
  ["-stats_mux_pre_fmt", "{n}@{pts}", "-stats_mux_pre", "/side"]
]) {
  it(`matches recorded mux statistics with ${args[0]} first`, async () => {
    const result = await run(args, { limits: { maxOutputBytes: 131072, maxMemoryBytes: 8388608, maxCpuMs: 2000 } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.volume.readFileSync("/out"), input);
    // Exact stable bytes recorded with FFmpeg 7.0.2-static.
    assert.equal(result.volume.readFileSync("/side", "utf8"), "0@0\n1@1\n");
  });
}

it("keeps custom formats scoped to their output", async () => {
  const result = await run(["-stats_mux_pre", "/first-stats", "-stats_mux_pre_fmt", "{n}@{pts}",
    "-frames:v", "1", "-f", "rawvideo", "/first", "-stats_mux_pre", "/side"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.volume.readFileSync("/first-stats", "utf8"), "0@0\n");
  assert.equal(result.volume.readFileSync("/side", "utf8"), "1 0 0 0\n1 0 1 0.5\n");
});

it("does not enable statistics when only a format is supplied", async () => {
  const result = await run(["-stats_mux_pre_fmt", "{n}@{pts}"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.volume.readFileSync("/out"), input);
  assert.equal(result.volume.existsSync("/side"), false);
});

it("counts custom statistics against the output limit", async () => {
  const result = await run(["-stats_mux_pre", "/side", "-stats_mux_pre_fmt", "{n}@{pts}"],
    { limits: { maxOutputBytes: input.length } });
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("maxOutputBytes"), result.stderr);
});

for (const args of [["-enc_time_base", "1/4"], ["-c:v", "copy"]]) {
  it(`uses packet timestamps for ${args.join(" ")}`, async () => {
    const result = await run(["-stats_mux_pre", "/side", "-stats_mux_pre_fmt", "{n}@{pts}",
      "-output_ts_offset", "5", ...args]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.volume.readFileSync("/side", "utf8"), args[0] === "-enc_time_base"
      ? "0@20\n1@22\n" : "0@10\n1@11\n");
  });
}

it("formats literal text, escaped braces and repeated directives", async () => {
  const result = await run(["-stats_mux_pre", "/side", "-stats_mux_pre_fmt", "\\{packet\\} {n}:{n}={pts}/{size}"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.volume.readFileSync("/side", "utf8"), "{packet} 0:0=0/96\n{packet} 1:1=1/96\n");
});

for (const format of ["{unknown}", "{pts", "{toString}"]) {
  it(`rejects invalid format ${format}`, async () => {
    const result = await run(["-stats_mux_pre", "/side", "-stats_mux_pre_fmt", format]);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("stats_mux_pre_fmt"), result.stderr);
  });
}

it("counts UTF-8 statistics bytes against the combined output limit", async () => {
  const args = ["-stats_mux_pre", "/side", "-stats_mux_pre_fmt", "é{n}"];
  const success = await run(args, { limits: { maxOutputBytes: input.length + 8 } });
  assert.equal(success.exitCode, 0, success.stderr);
  assert.equal(success.volume.readFileSync("/side", "utf8"), "é0\né1\n");
  const failure = await run(args, { limits: { maxOutputBytes: input.length + 7 } });
  assert.notEqual(failure.exitCode, 0);
  assert.ok(failure.stderr.includes("maxOutputBytes"), failure.stderr);
});
