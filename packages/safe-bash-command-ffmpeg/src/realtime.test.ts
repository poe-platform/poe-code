import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings: four gray 8x8 frames at 10 fps, unchanged bytes.
const input = Buffer.from(Array.from({ length: 256 }, (_, i) => i % 251));

async function run(filter: string, signal = new AbortController().signal, extra: string[] = []) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "keep" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "8x8",
      "-framerate", "10", "-i", "/in", "-vf", filter, ...extra, "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { ...result, stderr, volume };
}

for (const [filter, delays] of [
  ["realtime=speed=1", [100, 100, 100]],
  ["realtime=speed=4", [25, 25, 25]],
  ["realtime=limit=2", [100, 100, 100]],
  ["realtime=limit=0.001", []],
  ["setpts=PTS+10/TB,realtime", [100, 100, 100]],
  ["realtime=2:2", [50, 50, 50]]
] as const) {
  it(`paces ${filter} and preserves every byte`, async (t) => {
    let now = 0;
    const waits: number[] = [];
    t.mock.method(Date, "now", () => now);
    t.mock.method(globalThis, "setTimeout", (callback: () => void, delay = 0) => {
      if (delay > 0) waits.push(delay);
      now += delay;
      queueMicrotask(callback);
      return 0;
    });
    const result = await run(filter, undefined, filter.startsWith("setpts=") ? ["-fps_mode", "passthrough"] : []);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(waits.map(delay => Math.round(delay * 1e6) / 1e6), delays);
    assert.deepEqual(result.volume.readFileSync("/out"), input);
  });
}

for (const option of ["speed=0", "speed=-1", "speed=NaN", "speed=Infinity", "speed=", "limit=-1", "limit=bad", "unknown=1"]) {
  it(`rejects realtime ${option} without replacing output`, async () => {
    const result = await run(`realtime=${option}`);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /realtime: (invalid|unsupported)/);
    assert.equal(result.volume.readFileSync("/out", "utf8"), "keep");
  });
}

it("cancels a realtime timer", async (t) => {
  const controller = new AbortController();
  const reason = new Error("stop realtime");
  t.mock.method(globalThis, "setTimeout", (callback: () => void, delay = 0) => {
    queueMicrotask(() => delay > 0 ? controller.abort(reason) : callback());
    return 0;
  });
  await assert.rejects(run("realtime", controller.signal), error => error === reason);
});

it("paces an infinite loop lazily through a finite output limit", async (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "setTimeout", (callback: () => void, delay = 0) => {
    now += delay;
    queueMicrotask(callback);
    return 0;
  });
  const result = await run("loop=loop=-1:size=4,realtime", undefined, ["-frames:v", "4"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(Math.round(now), 300);
  assert.deepEqual(result.volume.readFileSync("/out"), input);
});
