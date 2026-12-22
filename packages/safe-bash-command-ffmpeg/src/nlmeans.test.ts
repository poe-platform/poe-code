import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker, type MediaResourceLimits } from "@poe-code/mp4-ast";
import { nlmeans } from "./nlmeans.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import recordings from "./fixtures/nlmeans-patch.json" with { type: "json" };

async function run(recording = recordings[0]!, filter?: string, limits?: MediaResourceLimits) {
  const { case: fixture } = recording;
  const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.files["/in"], "hex"), "/out": "KEEP" });
  const args = [...fixture.args];
  if (filter !== undefined) args[args.indexOf("-vf") + 1] = filter;
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: limits ?? fixture.limits }), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// FFmpeg 7.0.2 recordings, independently checked with replicated patch edges
// and exp(-sum(squared differences) / 400), two YUV444P frames per case.
for (const recording of recordings) {
  it(`matches recorded chroma patches for ${recording.case.name}`, async () => {
    const result = await run(recording);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, Buffer.from(recording.expectedHex, "hex"));
  });
}

it("preserves the same-format null control", async () => {
  const result = await run(recordings[0], "null");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, Buffer.from(recordings[0]!.case.files["/in"], "hex"));
});

it("inherits zero chroma sizes and accepts positional options", async () => {
  for (const filter of ["nlmeans=2:1:1:3:3", "nlmeans=s=2:p=1:pc=0:r=3:rc=0"]) {
    const result = await run(recordings[0], filter);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, Buffer.from(recordings[0]!.expectedHex, "hex"));
  }
});

function frame() {
  const width = 8, height = 8;
  const pixels = Buffer.from(recordings[0]!.case.files["/in"], "hex").subarray(0, width * height * 3);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 0.25, durationSeconds: 1 / 3, keyframe: true,
    native: { width, height, pixels, rgba: data, format: 5, fullRange: 0, colorspace: 5 } };
}

it("preserves timing, color metadata and source pixels while retaining only outputs", async () => {
  const source = frame(), original = Buffer.from(source.native.pixels);
  const budget = new MediaBudgetTracker();
  const output = await nlmeans([source, source], "s=2:p=1:r=3:pc=3:rc=3", budget);
  for (const result of output) {
    assert.equal(result.ptsSeconds, source.ptsSeconds);
    assert.equal(result.durationSeconds, source.durationSeconds);
    assert.equal(result.keyframe, source.keyframe);
    assert.equal(result.native!.rgba, result.data);
    assert.equal(result.native!.colorspace, source.native.colorspace);
    assert.equal(result.native!.fullRange, source.native.fullRange);
    assert.deepEqual(Buffer.from(result.native!.pixels), Buffer.from(recordings[1]!.expectedHex, "hex").subarray(0, 8 * 8 * 3));
  }
  assert.deepEqual(source.native.pixels, original);
  assert.deepEqual(source.data, new Uint8Array(8 * 8 * 4));
  assert.equal(budget.getStats().currentMemoryBytes, 8 * 8 * 7 * 2);
  assert.equal(budget.getStats().peakMemoryBytes, 8 * 8 * 7 * 2);
});

it("admits each frame before allocation and releases failed output reservations", async () => {
  for (const maxMemoryBytes of [100, 8 * 8 * 7 + 100]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    budget.allocateMemory(100);
    await assert.rejects(nlmeans([frame(), frame()], "s=2:p=1:r=3", budget), /maxMemoryBytes/);
    assert.equal(budget.getStats().currentMemoryBytes, 100);
  }
});

it("checks CPU and cancellation inside large patches and search windows", async () => {
  for (const options of ["p=99:r=3:pc=99", "p=1:r=99:pc=1"]) for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker(), controller = new AbortController();
    const reason = new Error("stop neighborhood work");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 4) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(nlmeans([frame(), frame()], options, budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("preserves earlier memory reservations when already cancelled", async () => {
  const budget = new MediaBudgetTracker();
  budget.allocateMemory(100);
  await assert.rejects(nlmeans([frame()], "", budget, AbortSignal.abort()));
  assert.equal(budget.getStats().currentMemoryBytes, 100);
});

for (const limits of [{ maxMemoryBytes: 1 }, { maxFrames: 1 }, { maxPixelsPerFrame: 63 }]) {
  it(`enforces ${Object.keys(limits)[0]} without replacing output`, async () => {
    const result = await run(recordings[0], undefined, limits);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(Object.keys(limits)[0]!), result.stderr);
    assert.equal(result.output.toString(), "KEEP");
  });
}

it("propagates CPU budget exhaustion", async () => {
  await assert.rejects(run(recordings[0], undefined, { maxCpuMs: -1 }), /maxCpuMs/);
});

for (const option of ["s=0", "s=31", "p=0", "pc=-1", "pc=100", "r=0", "rc=100", "pc=", "unknown=1"]) {
  it(`rejects ${option} without replacing output`, async () => {
    const result = await run(recordings[0], `nlmeans=${option}`);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /nlmeans/);
    assert.equal(result.output.toString(), "KEEP");
  });
}

it("rejects stale or unsupported retained pixels before allocation", async () => {
  const source = frame();
  for (const invalid of [
    { ...source, data: source.data.slice() },
    { ...source, native: { ...source.native, format: 0 } },
    { ...source, native: { ...source.native, pixels: source.native.pixels.subarray(1) } }
  ]) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(nlmeans([invalid], "", budget), /retained 8-bit YUV444P/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
