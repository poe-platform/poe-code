import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2: 1.5 seconds of 8 kHz mono PCM, last packet DTS 1.472 s.
// Recorded elapsed times: burst 0 ~976 ms; burst 0.25 ~1226 ms, same bytes.
const input = Buffer.alloc(24000);
const expected = Buffer.alloc(input.length);
for (let sample = 0; sample < input.length / 2; sample++) {
  input.writeInt16LE(2 * (sample % 512 - 256), sample * 2);
  expected.writeInt16LE(sample % 512 - 256, sample * 2);
}
const inputArgs = ["-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in"];

function clock(t: TestContext) {
  let now = 0;
  const waits: number[] = [];
  t.mock.method(Date, "now", () => Math.trunc(now));
  t.mock.method(performance, "now", () => now);
  t.mock.method(globalThis, "setTimeout", (callback: () => void, delay = 0) => {
    if (delay > 0) waits.push(delay);
    now += delay;
    queueMicrotask(callback);
    return 0;
  });
  return waits;
}

async function run(options: string[], extra: string[] = [], signal = new AbortController().signal,
  limits?: FfmpegCommandsOptions["limits"], volume = Volume.fromJSON({ "/in": input, "/out": "keep" })) {
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    args: ["-v", "error", "-y", ...options, ...inputArgs, ...extra,
      "-af", "volume=0.5", "-t", "1.7", "-f", "s16le", "/out"],
    cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { ...result, stderr, volume };
}

for (const [options, elapsed] of [
  [["-readrate", "1", "-readrate_initial_burst", "0"], 972],
  [["-readrate", "1", "-readrate_initial_burst", "0.25"], 1222],
  [["-readrate_initial_burst", "0.25", "-re"], 1222],
  [["-re", "-readrate_initial_burst", "2"], 0],
  [["-readrate_initial_burst", "0.25"], 0],
  [["-readrate", "0", "-readrate_initial_burst", "0.25"], 0]
] as const) {
  it(`honors initial burst ${options.join(" ")} without changing PCM`, async t => {
    const waits = clock(t);
    const result = await run([...options]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.volume.readFileSync("/out"), expected);
    assert.equal(Math.round(waits.reduce((sum, delay) => sum + delay, 0)), elapsed);
  });
}

for (const value of ["-0.1", "NaN", "Infinity", "invalid", "", "0.25junk"]) {
  it(`rejects invalid initial burst ${JSON.stringify(value)} before replacing output`, async () => {
    const result = await run(["-re", "-readrate_initial_burst", value]);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("readrate_initial_burst"));
    assert.equal(result.volume.readFileSync("/out", "utf8"), "keep");
  });
}

it("requires an initial burst argument and input placement", async () => {
  for (const extra of [["-readrate_initial_burst"], ["-readrate_initial_burst", "0.25"]]) {
    const result = await run([], extra);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("readrate_initial_burst"));
    assert.equal(result.volume.readFileSync("/out", "utf8"), "keep");
  }
});

it("resets initial burst at the next input", async t => {
  const waits = clock(t);
  const result = await run(["-re", "-readrate_initial_burst", "2", "-t", "0.25"],
    ["-re", ...inputArgs, "-map", "1:a"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.volume.readFileSync("/out"), expected);
  assert.equal(Math.round(waits.reduce((sum, delay) => sum + delay, 0)), 972);
});

it("cancels an initial-burst pacing wait without replacing output", async t => {
  const controller = new AbortController();
  const reason = new Error("cancel initial burst pacing");
  t.mock.method(Date, "now", () => 0);
  t.mock.method(performance, "now", () => 0);
  t.mock.method(globalThis, "setTimeout", (callback: () => void, delay = 0) => {
    queueMicrotask(() => delay > 0 ? controller.abort(reason) : callback());
    return 123;
  });
  const clear = t.mock.method(globalThis, "clearTimeout", () => {});
  const volume = Volume.fromJSON({ "/in": input, "/out": "keep" });
  await assert.rejects(run(["-re", "-readrate_initial_burst", "0.25"], [], controller.signal, undefined, volume),
    error => error === reason);
  assert.equal(volume.readFileSync("/out", "utf8"), "keep");
  assert.ok(clear.mock.calls.some(call => call.arguments[0] === 123));
});

for (const limits of [{ maxCpuMs: 100 }, { maxMemoryBytes: 128 }]) {
  it(`enforces ${Object.keys(limits)[0]} with input burst pacing`, async t => {
    clock(t);
    const result = await run(["-re", "-readrate_initial_burst", "0.25"], [], undefined, limits);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(Object.keys(limits)[0]!));
    assert.equal(result.volume.readFileSync("/out", "utf8"), "keep");
  });
}
