import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const output = ["-pix_fmt", "rgb24", "-f", "rawvideo"];

async function run(source: string, args: string[] = [], limits: FfmpegCommandsOptions["limits"] = {}, before: string[] = []) {
  const volume = Volume.fromJSON({});
  let stderr = "";
  let decodedFrames = 0;
  const result = await executeWithVolume(createFfmpegCommand({ limits, onMetrics(stats) {
    decodedFrames = stats.decodedFrames;
  } }), {
    command: "ffmpeg",
    args: ["-v", "error", ...before, "-f", "lavfi", "-i", source, ...args, ...output, "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { ...result, stderr, volume, decodedFrames };
}

for (const rate of [1, 4, 8]) {
  it(`generates only one requested color frame at ${rate} fps`, async () => {
    const result = await run(`color=size=64x48:rate=${rate}:duration=1`, ["-frames:v", "1"],
      { maxFrames: 2, maxMemoryBytes: 262144 });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.decodedFrames, 1);
    assert.deepEqual(result.volume.readFileSync("/out"), Buffer.alloc(9216));
  });
}

for (const source of ["color", "testsrc", "testsrc2", "smptebars", "smptehdbars"]) {
  it(`bounds ${source} generation without changing the first frame`, async () => {
    const full = await run(`${source}=s=64x48:r=4:d=1`);
    assert.equal(full.exitCode, 0, full.stderr);
    const limited = await run(`${source}=s=64x48:r=4:d=1`, ["-frames:v", "1"], { maxFrames: 1 });
    assert.equal(limited.exitCode, 0, limited.stderr);
    assert.equal(limited.decodedFrames, 1);
    assert.deepEqual(limited.volume.readFileSync("/out"), (full.volume.readFileSync("/out") as Buffer).subarray(0, 9216));
  });
}

for (const requested of [0, 2, 8]) {
  it(`respects source duration with ${requested} frames requested`, async () => {
    const result = await run("color=s=4x4:r=4:d=1", ["-frames:v", String(requested)], { maxFrames: requested });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.decodedFrames, Math.min(requested, 4));
    assert.deepEqual(result.volume.readFileSync("/out"), Buffer.alloc(Math.min(requested, 4) * 48));
  });
}

it("still enforces maxFrames when requested generation exceeds the budget", async () => {
  const result = await run("color=s=4x4:r=8:d=1", ["-frames:v", "3"], { maxFrames: 2 });
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("maxFrames"), result.stderr);
  assert.equal(result.volume.existsSync("/out"), false);
});

for (const args of [
  ["-vf", "reverse"],
  ["-filter_complex", "[0:v]reverse[v]", "-map", "[v]"]
]) {
  it(`retains future frames for ${args.join(" ")}`, async () => {
    const source = "testsrc=s=16x16:r=4:d=1";
    const full = await run(source);
    assert.equal(full.exitCode, 0, full.stderr);
    const result = await run(source, [...args, "-frames:v", "1"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.decodedFrames, 4);
    assert.deepEqual(result.volume.readFileSync("/out"), (full.volume.readFileSync("/out") as Buffer).subarray(3 * 768));
  });
}

for (const before of [true, false]) {
  it(`retains frames for ${before ? "input" : "output"} seeking`, async () => {
    const source = "testsrc=s=16x16:r=4:d=1";
    const full = await run(source);
    assert.equal(full.exitCode, 0, full.stderr);
    const seek = ["-ss", "0.5"];
    const result = await run(source, [...(before ? [] : seek), "-frames:v", "1"], {}, before ? seek : []);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.volume.readFileSync("/out"), (full.volume.readFileSync("/out") as Buffer).subarray(2 * 768, 3 * 768));
  });
}

it("preserves the full source for another output", async () => {
  const result = await run("color=s=4x4:r=4:d=1", ["-frames:v", "1", ...output, "/first"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.volume.readFileSync("/first"), Buffer.alloc(48));
  assert.deepEqual(result.volume.readFileSync("/out"), Buffer.alloc(4 * 48));
});

it("keeps generation intact for an inline source filter", async () => {
  const source = "testsrc=s=16x16:r=4:d=1,format=rgb24";
  const full = await run(source);
  const limited = await run(source, ["-frames:v", "1"]);
  assert.equal(full.exitCode, 0, full.stderr);
  assert.equal(limited.exitCode, 0, limited.stderr);
  assert.equal(limited.decodedFrames, 4);
  assert.deepEqual(limited.volume.readFileSync("/out"), (full.volume.readFileSync("/out") as Buffer).subarray(0, 768));
});
