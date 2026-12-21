import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { owdenoise } from "./owdenoise.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/owdenoise-yuv444p.json" with { type: "json" };

async function run(input: Buffer, width: number, height: number, filter: string) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", `${width}x${height}`,
      "-framerate", "4", "-i", "/in", "-vf", filter, "-fps_mode", "passthrough", "-pix_fmt", "yuv444p",
      "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  } as never, volume);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// FFmpeg 7.0.2, three YUV444P frames. Record input and both-active output once:
// isolated-strength recordings are identical on active planes and preserve the others.
for (const { width, height, input, output } of cases) {
  for (const [ls, cs] of [[0, 0], [5, 0], [0, 6], [5, 6]]) {
    it(`matches owdenoise planes at ${width}x${height}, ls=${ls}, cs=${cs}`, async () => {
      const source = Buffer.from(input, "base64");
      const filtered = Buffer.from(output, "base64");
      const result = await run(source, width, height, `owdenoise=depth=8:ls=${ls}:cs=${cs}`);
      assert.equal(result.exitCode, 0, result.stderr);
      const size = width * height;
      assert.equal(result.output.length, size * 3 * 3);
      for (let frame = 0; frame < 3; frame++) for (let plane = 0; plane < 3; plane++) {
        const offset = (frame * 3 + plane) * size;
        const expected = (plane === 0 ? ls : cs) ? filtered : source;
        assert.deepEqual(result.output.subarray(offset, offset + size), expected.subarray(offset, offset + size));
      }
    });
  }
}

it("accepts long strength names and positional options", async () => {
  const { width, height, input, output } = cases[0]!;
  for (const options of ["depth=8:luma_strength=5:chroma_strength=6", "8:5:6"]) {
    const result = await run(Buffer.from(input, "base64"), width, height, `owdenoise=${options}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, Buffer.from(output, "base64"));
  }
});

it("preserves the null control", async () => {
  const { width, height, input } = cases[0]!;
  const source = Buffer.from(input, "base64");
  const result = await run(source, width, height, "null");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, source);
});

function frame(width = 48, height = 48) {
  const data = new Uint8Array(width * height * 4);
  const pixels = new Uint8Array(width * height * 3).fill(100);
  return { width, height, data, ptsSeconds: 0.25, durationSeconds: 0.25, keyframe: true,
    native: { width, height, pixels, rgba: data, format: 5, fullRange: 0, colorspace: 5 } };
}

it("keeps timing, source bytes and color metadata while reusing admitted scratch", async () => {
  const source = frame();
  const budget = new MediaBudgetTracker();
  const result = await owdenoise([source, source, source], "ls=5:cs=6", budget);
  assert.equal(result.length, 3);
  for (const output of result) {
    assert.equal(output.ptsSeconds, source.ptsSeconds);
    assert.equal(output.durationSeconds, source.durationSeconds);
    assert.equal(output.native!.colorspace, source.native.colorspace);
    assert.equal(output.native!.fullRange, source.native.fullRange);
    assert.equal(output.native!.rgba, output.data);
    assert.deepEqual(output.native!.pixels, source.native.pixels);
  }
  assert.deepEqual(source.data, new Uint8Array(48 * 48 * 4));
  assert.deepEqual(source.native.pixels, new Uint8Array(48 * 48 * 3).fill(100));
  assert.equal(budget.getStats().currentMemoryBytes, 48 * 48 * 7 * 3);
  assert.equal(budget.getStats().peakMemoryBytes, 48 * 48 * (7 * 3 + (3 + 4 * 5) * 4));
});

it("preserves zero-strength frames without allocating scratch or output", async () => {
  const source = frame(), budget = new MediaBudgetTracker({ maxMemoryBytes: 1 });
  const result = await owdenoise([source], "ls=0:cs=0", budget);
  assert.equal(result[0], source);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

it("admits scratch before allocation and releases reservations on rejection", async () => {
  const scratch = 48 * 48 * (3 + 4 * 5) * 4;
  for (const maxMemoryBytes of [scratch - 1, scratch + 1]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    await assert.rejects(owdenoise([frame()], "ls=5:cs=6", budget), /maxMemoryBytes/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("checks CPU within wavelet processing and releases failed output and scratch", async () => {
  const budget = new MediaBudgetTracker();
  const reason = new Error("CPU exhausted");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 8) throw reason; };
  await assert.rejects(owdenoise([frame()], "ls=5:cs=6", budget), error => error === reason);
  assert.equal(checks, 8);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("honors cancellation during processing and between inactive frames", async () => {
  for (const argument of ["ls=5:cs=6", "ls=0:cs=0"]) {
    const controller = new AbortController(), budget = new MediaBudgetTracker();
    const reason = new Error("stop owdenoise");
    let checks = 0;
    budget.checkCpu = () => { if (++checks === (argument === "ls=0:cs=0" ? 2 : 8)) controller.abort(reason); };
    await assert.rejects(owdenoise([frame(), frame()], argument, budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("does not release existing reservations when cancelled before admission", async () => {
  const budget = new MediaBudgetTracker();
  budget.allocateMemory(100);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(owdenoise([frame()], "", budget, controller.signal), /abort/i);
  assert.equal(budget.getStats().currentMemoryBytes, 100);
});

for (const argument of ["depth=7", "depth=17", "ls=-1", "cs=1001", "ls=", "unknown=1"]) {
  it(`rejects ${argument} without replacing output`, async () => {
    const result = await run(Buffer.alloc(48 * 48 * 3), 48, 48, `owdenoise=${argument}`);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("owdenoise"), result.stderr);
    assert.equal(result.output.toString(), "KEEP");
  });
}

it("rejects unsupported or stale native pixels and changing dimensions", async () => {
  const source = frame();
  for (const frames of [
    [{ ...source, native: { ...source.native, format: 8 } }],
    [{ ...source, data: source.data.slice() }],
    [source, frame(64, 48)]
  ]) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(owdenoise(frames, "", budget), /owdenoise:/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
