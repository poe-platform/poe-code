import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { executeWithVolume } from "./test-filesystem.test.js";
import { createFfmpegCommand } from "./index.js";
import fixture from "./fixtures/output-time-base.json" with { type: "json" };

async function run(options: string[], checkBudget?: () => void) {
  const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.inputHex, "hex") });
  let stdout = "", stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: {
    maxCpuMs: 1000, maxMemoryBytes: 8 * 1024 * 1024
  } }), {
    args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv420p",
      "-video_size", "16x16", "-framerate", "5", "-i", "/in",
      ...options, "-pix_fmt", "yuv420p", "-bitexact", "-f", "framecrc", "-"],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    ...(checkBudget ? { checkBudget } : {}),
    stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { ...result, stdout, stderr, volume };
}

for (const { clock, output } of fixture.cases) {
  for (const option of ["-time_base", "-enc_time_base"]) {
    it(`${option} ${clock} matches recorded native framecrc bytes`, async () => {
      const result = await run([option, clock]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, output);
      assert.deepEqual(result.volume.readFileSync("/in"), Buffer.from(fixture.inputHex, "hex"));
    });
  }
}

for (const { options, output } of fixture.timingCases) {
  it(`keeps stream and encoder clocks separate: ${options.join(" ")}`, async () => {
    const result = await run(options);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, output);
  });
}

for (const option of ["-time_base:v", "-time_base:v:0", "-time_base:V:0", "-time_base:0"]) {
  it(`${option} selects the output video stream`, async () => {
    const result = await run([option, "2/20"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, fixture.cases[1]!.output);
  });
}

it("keeps stream clocks local to the selected stream and output", async () => {
  const result = await run(["-time_base", "1:10", "-time_base:v:0", "1:5",
    "-bitexact", "-f", "framecrc", "/first", "-time_base:a", "1:10"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.volume.readFileSync("/first").toString(), fixture.cases[0]!.output);
  assert.equal(result.stdout, fixture.cases[0]!.output);
});

for (const value of ["0", "-1", "1:0", "1:-5", "bad", "demux", "filter", "1:2:3", ""]) {
  it(`rejects invalid output time base ${JSON.stringify(value)}`, async () => {
    const result = await run(["-time_base", value]);
    assert.equal(result.exitCode, 234, result.stderr);
    assert.ok(result.stderr.includes("Invalid value for -time_base"), result.stderr);
    assert.equal(result.stdout, "");
    assert.deepEqual(Object.keys(result.volume.toJSON()), ["/in"]);
  });
}

it("uses the stream clock for image packet filenames", async () => {
  const result = await run(["-time_base", "1:10", "-frames:v", "2", "-frame_pts", "1", "/frame%d.ppm"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(Object.keys(result.volume.toJSON()).filter(path => path.startsWith("/frame")).sort(),
    ["/frame0.ppm", "/frame2.ppm"]);
});

it("retains caller budget checks during output clock processing", async () => {
  let checks = 0;
  const control = await run(["-time_base", "1:10"], () => { checks++; });
  assert.equal(control.exitCode, 0, control.stderr);
  assert.ok(checks > 2);
  const stop = checks - 1;
  const reason = new Error("output clock processing stopped");
  checks = 0;
  await assert.rejects(run(["-time_base", "1:10"], () => {
    if (++checks === stop) throw reason;
  }), error => error === reason);
});
