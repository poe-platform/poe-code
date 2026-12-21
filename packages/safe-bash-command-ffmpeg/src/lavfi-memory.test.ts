import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { Volume } from "memfs";
import type { CommandContext } from "safe-bash-contracts/command";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const pixels = 64 * 48;
const sources = [
  { name: "color", bytes: pixels * 5.5 },
  { name: "color", format: ",format=rgba", bytes: pixels * 4 },
  { name: "testsrc", bytes: pixels * 4 },
  { name: "testsrc2", bytes: pixels * 5.5 },
  { name: "smptebars", bytes: pixels * 5.5 },
  { name: "smptehdbars", bytes: pixels * 5.5 }
];

async function run(source: typeof sources[number], count: number, limits: FfmpegCommandsOptions["limits"] = {},
  context: Partial<CommandContext> = {}) {
  const volume = new Volume();
  let stderr = "";
  let metrics: ReturnType<MediaBudgetTracker["getStats"]> | undefined;
  const result = await executeWithVolume(createFfmpegCommand({ limits, onMetrics(stats) { metrics = stats; } }), {
    command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i",
      `${source.name}=size=64x48:rate=${count}:duration=1${source.format ?? ""}`,
      "-frames:v", String(count), "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, ...context
  }, volume);
  return { ...result, volume, stderr, metrics };
}

for (const source of sources) {
  const label = `${source.name}${source.format ?? ""}`;
  it(`charges retained ${label} frames before allocation and releases them`, async t => {
    let getStats: MediaBudgetTracker["getStats"] | undefined;
    const allocate = MediaBudgetTracker.prototype.allocateMemory;
    t.mock.method(MediaBudgetTracker.prototype, "allocateMemory", function (this: MediaBudgetTracker, bytes: number) {
      getStats ??= this.getStats.bind(this);
      return allocate.call(this, bytes);
    });
    let frameAllocations = 0;
    t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
      construct(target, args) {
        if (args[0] === (source.bytes === pixels * 4 ? pixels * 4 : pixels * 1.5)) frameAllocations++;
        return Reflect.construct(target, args);
      }
    }));
    let reserved = 0;
    const result = await run(source, 8, { maxMemoryBytes: 32768 }, { memoryBudget: { reserve(bytes) {
      reserved += bytes;
      return () => { reserved -= bytes; };
    } } });
    assert.equal(result.exitCode, 1, result.stderr);
    assert.match(result.stderr, /maxMemoryBytes/);
    assert.equal(result.volume.existsSync("/out"), false);
    assert.equal(frameAllocations, Math.floor(32768 / source.bytes));
    assert.equal(getStats?.().currentMemoryBytes, 0);
    assert.equal(reserved, 0);
  });

  it(`reports exact ${label} retained peaks and preserves eight-frame output`, async () => {
    const one = await run(source, 1, { maxMemoryBytes: source.bytes });
    assert.equal(one.exitCode, 0, one.stderr);
    assert.equal(one.volume.readFileSync("/out").length, pixels * 3);
    assert.equal(one.metrics?.decodedFrames, 1);
    assert.equal(one.metrics?.peakMemoryBytes, source.bytes);
    const control = await run(source, 8);
    const limited = await run(source, 8, { maxMemoryBytes: source.bytes * 8 });
    assert.equal(control.exitCode, 0, control.stderr);
    assert.equal(limited.exitCode, 0, limited.stderr);
    assert.equal(limited.volume.readFileSync("/out").length, 73728);
    assert.deepEqual(limited.volume.readFileSync("/out"), control.volume.readFileSync("/out"));
    assert.equal(limited.metrics?.decodedFrames, 8);
    assert.equal(limited.metrics?.peakMemoryBytes, source.bytes * 8);
    if (source.name === "color") assert.deepEqual(limited.volume.readFileSync("/out"), Buffer.alloc(73728));
  });

  it(`rejects a one-byte ${label} cap`, async () => {
    const result = await run(source, 1, { maxMemoryBytes: 1 });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /maxMemoryBytes/);
    assert.equal(result.volume.existsSync("/out"), false);
  });
}

for (const cancel of [false, true]) {
  it(`releases retained lavfi frames after ${cancel ? "cancellation" : "success"}`, async t => {
    let getStats: MediaBudgetTracker["getStats"] | undefined;
    const allocate = MediaBudgetTracker.prototype.allocateMemory;
    t.mock.method(MediaBudgetTracker.prototype, "allocateMemory", function (this: MediaBudgetTracker, bytes: number) {
      getStats ??= this.getStats.bind(this);
      return allocate.call(this, bytes);
    });
    const controller = new AbortController();
    const reason = new Error("cancel retained lavfi frames");
    let reserved = 0;
    const execution = run(sources[0]!, 8, {}, { signal: controller.signal, memoryBudget: { reserve(bytes) {
      reserved += bytes;
      if (cancel) controller.abort(reason);
      return () => { reserved -= bytes; };
    } } });
    if (cancel) await assert.rejects(execution, error => error === reason);
    else assert.equal((await execution).exitCode, 0);
    assert.equal(getStats?.().currentMemoryBytes, 0);
    assert.equal(reserved, 0);
  });
}

for (const limits of [{ maxFrames: 2 }, { maxPixelsPerFrame: pixels - 1 }, { maxOutputBytes: 1 }]) {
  it(`preserves lavfi ${Object.keys(limits)[0]} limits`, async () => {
    const result = await run(sources[0]!, 8, limits);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(Object.keys(limits)[0]!));
    assert.equal(result.volume.existsSync("/out"), false);
  });
}

it("preserves the lavfi CPU limit", async () => {
  await assert.rejects(run(sources[0]!, 8, { maxCpuMs: -1 }), /maxCpuMs/);
});
