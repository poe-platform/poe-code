import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker, type MediaResourceLimits } from "@poe-code/mp4-ast";
import { cas } from "./cas.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function run(filter: string, input: Uint8Array, width = 8, height = 6, limits?: MediaResourceLimits) {
  const volume = Volume.fromJSON({ "/in": Buffer.from(input), "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", `${width}x${height}`,
      "-framerate", "4", "-i", "/in", "-vf", filter, "-fps_mode", "passthrough", "-pix_fmt", "gray",
      "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  } as never, volume);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// Recorded FFmpeg 7.0.2 results: float32 arithmetic changes even constant fields.
for (const [width, height, frames] of [[8, 6, 4], [32, 24, 4], [32, 24, 12]] as const) {
  const size = width * height;
  it(`matches CAS constant-frame rounding at ${width}x${height}/${frames}`, async () => {
    const input = Buffer.from(Array.from({ length: size * frames }, (_, i) => [64, 96, 160, 192][Math.floor(i / size) % 4]!));
    const expected = Buffer.from(Array.from({ length: input.length }, (_, i) => [64, 95, 159, 192][Math.floor(i / size) % 4]!));
    const result = await run("cas=strength=0.5:planes=1", input, width, height);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, expected);
  });
  for (const filter of ["null", "cas=strength=0.5:planes=0"]) {
    it(`preserves patterned frames with ${filter} at ${width}x${height}/${frames}`, async () => {
      const input = Buffer.from(Array.from({ length: size * frames }, (_, i) =>
        (13 * (i % width) + 29 * Math.floor(i % size / width) + 37 * Math.floor(i / size)) % 256));
      const result = await run(filter, input, width, height);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(result.output, input);
    });
  }
}

for (const filter of ["cas=0.5:1", "cas=strength=1/2", "cas=0.5:7:"]) {
  it(`accepts CAS positional options, expressions and default planes: ${filter}`, async () => {
    const result = await run(filter, Buffer.alloc(48, 96));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, Buffer.alloc(48, 95));
  });
}

for (const option of ["strength=-1", "strength=2", "strength=NAN", "strength=", "planes=-1", "planes=16", "unknown=1"]) {
  it(`rejects invalid CAS ${option} without replacing output`, async () => {
    const result = await run(`cas=${option}`, Buffer.alloc(48, 96));
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(option.startsWith("unknown") ? "cas: unsupported option" : "cas: invalid"), result.stderr);
    assert.equal(result.output.toString(), "KEEP");
  });
}

it("accounts for CAS output memory before allocating", async () => {
  const input = Buffer.alloc(32 * 24, 96);
  const control = await run("null", input, 32, 24, { maxMemoryBytes: 6500 });
  assert.equal(control.exitCode, 0, control.stderr);
  const result = await run("cas=strength=0.5", input, 32, 24, { maxMemoryBytes: 6500 });
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.output.toString(), "KEEP");
});

it("selects CAS by timestamp without changing frame order", async () => {
  const result = await run("cas=0.5:enable='eq(t,0.25)'", Buffer.alloc(48 * 3, 96));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, Buffer.concat([Buffer.alloc(48, 96), Buffer.alloc(48, 95), Buffer.alloc(48, 96)]));
});

it("bypasses grayscale when only a different plane is selected", async () => {
  const result = await run("cas=0.5:2", Buffer.alloc(48, 96));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, Buffer.alloc(48, 96));
});

it("honors cancellation within a CAS frame and rejects unsupported color input", async () => {
  const data = new Uint8Array(128 * 128 * 4).fill(96);
  const frame = { data, width: 128, height: 128, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true };
  await assert.rejects(cas([frame], "", "rgb24", new MediaBudgetTracker()), /only 8-bit grayscale/);
  const controller = new AbortController();
  const reason = new Error("stop CAS");
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 2) controller.abort(reason); };
  await assert.rejects(cas([frame], "0.5", "gray", budget, controller.signal), error => error === reason);
  assert.equal(checks, 2);
});
