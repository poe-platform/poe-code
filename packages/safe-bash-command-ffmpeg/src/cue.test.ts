import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const input = Buffer.from(Array.from({ length: 256 }, (_, index) => index % 251));

async function run(filter: string, options?: FfmpegCommandsOptions, signal = new AbortController().signal) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const execution = executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg",
    args: ["-y", "-v", "error", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "8x8",
      "-framerate", "10", "-i", "/in", "-vf", filter, "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { execution, volume, stderr: () => stderr };
}

// FFmpeg 7.0.2 preserves all four 8x8 gray frames in these scheduling cases.
for (const [option, wait] of [
  ["cue=0:buffer=0", false],
  ["cue=1799999999999999", false],
  ["cue=FUTURE:buffer=0", true],
  ["cue=FUTURE:preroll=0", true],
  ["cue=FUTURE:preroll=1", false],
  ["cue=FUTURE:preroll=300ms", true],
  ["cue=FUTURE:preroll=301ms", false],
  ["FUTURE:0:0", true]
] as const) {
  it(`schedules cue=${option} and preserves its samples`, async t => {
    const start = 1800000000000;
    let now = start;
    const delays: number[] = [];
    t.mock.method(Date, "now", () => now);
    t.mock.method(globalThis, "setTimeout", (callback: () => void, delay = 0) => {
      delays.push(delay);
      now += delay;
      queueMicrotask(callback);
      return 0;
    });
    const filter = `cue=${option.replace("FUTURE", String(start * 1000 + 220000))}`;
    const result = await run(filter);
    assert.equal((await result.execution).exitCode, 0, result.stderr());
    assert.equal(now - start, wait ? 220 : 0);
    assert.deepEqual(delays.filter(delay => delay > 0), wait ? [220] : []);
    assert.deepEqual(result.volume.readFileSync("/out"), input);
  });
}

it("cancels a future cue and clears its timer without replacing output", async t => {
  const controller = new AbortController();
  const reason = new Error("cancel cue");
  let cleared = false;
  t.mock.method(globalThis, "setTimeout", (callback: () => void, delay = 0) => {
    queueMicrotask(() => delay > 0 ? controller.abort(reason) : callback());
    return 123;
  });
  t.mock.method(globalThis, "clearTimeout", () => { cleared = true; });
  const result = await run(`cue=${Date.now() * 1000 + 220000}`, undefined, controller.signal);
  await assert.rejects(result.execution, error => error === reason);
  assert.ok(cleared);
  assert.equal(result.volume.readFileSync("/out").toString(), "KEEP");
});

for (const maxCpuMs of [100, 5000]) {
  it(`checks the ${maxCpuMs}ms CPU budget during bounded cue waits`, async t => {
    const start = 1800000000000;
    let now = start;
    const delays: number[] = [];
    t.mock.method(Date, "now", () => now);
    t.mock.method(globalThis, "setTimeout", (callback: () => void, delay = 0) => {
      if (delay > 0) delays.push(delay);
      now += delay;
      queueMicrotask(callback);
      return 0;
    });
    const result = await run(`cue=${start * 1000 + 2200000}`, { limits: { maxCpuMs } });
    if (maxCpuMs === 100) {
      assert.notEqual((await result.execution).exitCode, 0);
      assert.match(result.stderr(), /maxCpuMs/);
      assert.deepEqual(delays, [1000]);
      assert.equal(result.volume.readFileSync("/out").toString(), "KEEP");
    } else {
      assert.equal((await result.execution).exitCode, 0, result.stderr());
      assert.deepEqual(delays, [1000, 1000, 200]);
      assert.deepEqual(result.volume.readFileSync("/out"), input);
    }
  });
}

it("keeps cue input under the memory budget without replacing output", async () => {
  const result = await run("cue=0", { limits: { maxMemoryBytes: 128 } });
  assert.notEqual((await result.execution).exitCode, 0);
  assert.match(result.stderr(), /maxMemoryBytes/);
  assert.equal(result.volume.readFileSync("/out").toString(), "KEEP");
});

for (const option of ["cue=-1", "cue=NaN", "cue=Infinity", "cue=", "preroll=-1", "buffer=-1", "unknown=1"]) {
  it(`rejects cue ${option} without replacing output`, async () => {
    const result = await run(`cue=${option}`);
    assert.notEqual((await result.execution).exitCode, 0);
    assert.equal(result.volume.readFileSync("/out").toString(), "KEEP");
  });
}
