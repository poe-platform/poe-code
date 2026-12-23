import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import type { CommandContext } from "safe-bash-contracts/command";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const rgb = Buffer.from(Array.from({ length: 192 }, (_, i) => i * 47 % 256));
const gray = Buffer.from("26b340b05aca744e8e68a835c24fbf69d9835d9d2ab744b45ece7852926cac39c653c36d478761a12ebb48b862d27c569670b03dad57c7714b8b65a532bf4cbc", "hex");
const fixtures = [
  { codec: "ppm", bytes: Buffer.concat([Buffer.from("P6\n8 8\n255\n"), rgb]), rgb, frameBytes: 256 },
  { codec: "pgm", bytes: Buffer.concat([Buffer.from("P5\n8 8\n255\n"), gray]),
    rgb: Buffer.from([...gray].flatMap(value => [value, value, value])), frameBytes: 320 },
  { codec: "png", bytes: Buffer.from("89504e470d0a1a0a0000000d49484452000000080000000808020000004b6d29dc000000097048597300000000000000010084791773000000d349444154789c01c80037ff00002f5e8dbceb1a4978a7d605346392c1f01f4e7dacdb0a39006897c6f5245382b1e00f3e6d9ccbfa295887b6e5144372a100d0ff2e5d8cbbea194877a6d504336291c0ef1e4d7cabda0900386796c5f4235281b0df0e3d6c9bcaf9285786b5e413427100a0cffe2d5c8bbae9184776a5d403326190bfee1d4c7baad90008376695c4f3225180afde0d3c6b9ac9f8275685b4e3124100709fcefd2c5b8ab9e8174675a4d30231608fbeed1c4b7aa900d807366594c3f221507faedd0c3b6a99c8f7265584b3e21105e35f61eb80b04a0000000049454e44ae426082", "hex"), rgb, frameBytes: 256 }
];

async function run(fixture: typeof fixtures[number], count: number, maxMemoryBytes: number,
  memoryBudget?: CommandContext["memoryBudget"], signal = new AbortController().signal) {
  const volume = Volume.fromJSON({ "/in": Buffer.concat(Array.from({ length: count }, () => fixture.bytes)) });
  let stderr = "";
  let metrics: ReturnType<MediaBudgetTracker["getStats"]> | undefined;
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxMemoryBytes },
    onMetrics(stats) { metrics = stats; } }), {
    command: "ffmpeg", args: ["-v", "error", "-y", "-f", "image2pipe", "-c:v", fixture.codec,
      "-framerate", "5", "-i", "/in", "-fps_mode", "passthrough", "-c:v", "rawvideo",
      "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal, ...(memoryBudget ? { memoryBudget } : {}),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { ...result, volume, stderr, metrics };
}

for (const fixture of fixtures) {
  for (const count of [1, 2, 3]) {
    it(`accounts for every retained ${fixture.codec} plane across ${count} frames`, async t => {
      let getStats: MediaBudgetTracker["getStats"] | undefined;
      const allocate = MediaBudgetTracker.prototype.allocateMemory;
      t.mock.method(MediaBudgetTracker.prototype, "allocateMemory", function (this: MediaBudgetTracker, bytes: number) {
        getStats ??= this.getStats.bind(this);
        return allocate.call(this, bytes);
      });
      const retained = (fixture.bytes.length + fixture.frameBytes) * count;
      // Reading the input temporarily holds both its chunks and their joined buffer.
      const required = Math.max(fixture.bytes.length * count * 2, retained);
      let live = 0;
      const memoryBudget = { reserve(bytes: number) {
        live += bytes;
        return () => { live -= bytes; };
      } };
      for (const limit of [1, required - 1, required]) {
        getStats = undefined;
        const result = await run(fixture, count, limit, memoryBudget);
        if (limit < required) {
          assert.equal(result.exitCode, 1);
          assert.match(result.stderr, /maxMemoryBytes/);
          assert.equal(result.volume.existsSync("/out"), false);
        } else {
          assert.equal(result.exitCode, 0, result.stderr);
          assert.deepEqual(result.volume.readFileSync("/out"), Buffer.concat(Array.from({ length: count }, () => fixture.rgb)));
          assert.equal(result.metrics?.decodedFrames, count);
          assert.equal(result.metrics?.peakMemoryBytes, required);
          assert.equal(result.metrics?.currentMemoryBytes, retained);
        }
        assert.equal(getStats?.().currentMemoryBytes, 0);
        assert.equal(live, 0);
      }
    });
  }
}

for (const cancel of [false, true]) {
  it(`rejects ${cancel ? "cancellation" : "memory denial"} before allocating the next RGBA frame`, async t => {
    const fixture = fixtures[0]!;
    const controller = new AbortController();
    const reason = new Error("stop image decode");
    let allocations = 0;
    let stopped = false;
    let allocationsAfterStop = 0;
    t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
      construct(target, args) {
        if (args[0] === 256) {
          allocations++;
          if (stopped) allocationsAfterStop++;
        }
        return Reflect.construct(target, args);
      }
    }));
    let live = 0;
    await assert.rejects(run(fixture, 3, 4096, { reserve(bytes) {
      if (allocations > 0) {
        stopped = true;
        if (cancel) controller.abort(reason);
        else throw reason;
      }
      live += bytes;
      return () => { live -= bytes; };
    } }, controller.signal), error => error === reason);
    assert.ok(allocations > 0);
    assert.equal(allocationsAfterStop, 0);
    assert.equal(live, 0);
  });
}

it("releases earlier frames when a later image packet fails to decode", async t => {
  const fixture = fixtures[0]!;
  let getStats: MediaBudgetTracker["getStats"] | undefined;
  const allocate = MediaBudgetTracker.prototype.allocateMemory;
  t.mock.method(MediaBudgetTracker.prototype, "allocateMemory", function (this: MediaBudgetTracker, bytes: number) {
    getStats ??= this.getStats.bind(this);
    return allocate.call(this, bytes);
  });
  let live = 0;
  const result = await run({ ...fixture, bytes: Buffer.concat([fixture.bytes, fixture.bytes.subarray(0, 20)]) }, 1, 4096,
    { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /image2pipe/);
  assert.equal(result.volume.existsSync("/out"), false);
  assert.equal(getStats?.().currentMemoryBytes, 0);
  assert.equal(live, 0);
});
