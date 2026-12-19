import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { encodeWav } from "@poe-code/audio-ast";
import { parseWav } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";

async function run(filter: string, signal = new AbortController().signal) {
  const volume = Volume.fromJSON({});
  const samples = Float64Array.from({ length: 4000 }, (_, i) => (i % 8 - 4) / 32768);
  volume.writeFileSync("/in.wav", encodeWav({ sampleRate: 8000, channels: [samples] }));
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-i", "/in.wav", "-af", filter, "-c:a", "pcm_s16le", "/out.wav"],
    cwd: "/", env: {}, signal,

    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { ...result, stderr, volume, samples };
}

for (const [filter, elapsed] of [
  ["arealtime", 450],
  ["arealtime=speed=1000", 1],
  ["arealtime=2:2", 225],
  ["arealtime=limit=10ms", 0],
  ["asetpts=PTS+10/TB,arealtime", 450],
  ["asetpts=2*PTS,arealtime", 900]
] as const) {
  it(`paces ${filter} without changing PCM samples`, async (t) => {
    let now = 0;
    t.mock.method(Date, "now", () => Math.trunc(now));
    t.mock.method(globalThis, "setTimeout", (callback: () => void, delay = 0) => {
      now += delay;
      queueMicrotask(callback);
      return 0;
    });
    const result = await run(`asetnsamples=n=400:p=0,${filter}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(Math.abs(now - elapsed) < 0.00001, `waited ${now} ms; expected ${elapsed}`);
    const actual = parseWav(result.volume.readFileSync("/out.wav") as Buffer).tracks[0]!.decodedAudio!.channelData[0]!;
    assert.deepEqual(Array.from(actual), Array.from(result.samples));
  });
}

for (const option of ["speed=0", "speed=-1", "speed=NaN", "speed=Infinity", "speed=", "unknown=1", "limit=bad"]) {
  it(`rejects arealtime ${option} before writing output`, async () => {
    const result = await run(`arealtime=${option}`);
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.volume.existsSync("/out.wav"), false);
  });
}

it("cancels an arealtime wait without writing output", async (t) => {
  const controller = new AbortController();
  const reason = new Error("cancel pacing");
  t.mock.method(globalThis, "setTimeout", (callback: () => void, delay = 0) => {
    queueMicrotask(() => delay > 0 ? controller.abort(reason) : callback());
    return 0;
  });
  await assert.rejects(run("asetnsamples=n=400:p=0,arealtime", controller.signal), reason);
});

for (const limit of ["1", "0", "-1", "-1ms"]) {
  it(`admits only nonnegative arealtime limit=${limit} without replacing output on failure`, async (t) => {
    let now = 0;
    t.mock.method(Date, "now", () => Math.trunc(now));
    t.mock.method(globalThis, "setTimeout", (callback: () => void, delay = 0) => {
      now += delay;
      queueMicrotask(callback);
      return 0;
    });
    const input = Buffer.alloc(80 * 2);
    for (let i = 0; i < 80; i++) input.writeInt16LE(i, i * 2);
    const original = Buffer.from("existing output");
    const volume = Volume.fromJSON({ "/in": input, "/out": original });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
        "-af", `asetnsamples=n=8:p=0,arealtime=limit=${limit}:speed=1`, "-f", "s16le", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    if (limit.startsWith("-")) {
      assert.notEqual(result.exitCode, 0);
      assert.match(stderr, /arealtime: invalid limit/);
      assert.deepEqual(volume.readFileSync("/out"), original);
      assert.equal(now, 0);
    } else {
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(volume.readFileSync("/out"), input);
    }
  });
}
