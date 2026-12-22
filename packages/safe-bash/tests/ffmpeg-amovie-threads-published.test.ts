import assert from "node:assert/strict";
import { test } from "node:test";
import { setEnvironmentData } from "node:worker_threads";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-amovie-threads.json" with { type: "json" };

// Recorded FFmpeg 7.0.2: one second of mono FLAC at 8 kHz, identical PCM
// with dec_threads=1 and 2. Omit arealtime pacing; observe worker dispatch
// directly instead of sampling process thread counts or asserting timings.
const flac = inflateSync(Buffer.from(fixture.flac, "base64"));
const pcm = inflateSync(Buffer.from(fixture.pcm, "base64"));

test("bundled amovie assigns two additional decoder workers for dec_threads=2", async t => {
  const [runtime] = await preloadFfmpegWasm();
  const originalSource = runtime.source;
  const peak = new Int32Array(new SharedArrayBuffer(4));
  setEnvironmentData("amovie-thread-peak", peak.buffer);
  t.after(() => {
    Object.assign(runtime, { source: originalSource });
    setEnvironmentData("amovie-thread-peak", undefined);
  });
  Object.assign(runtime, { source: originalSource + `
    const originalCreateMedia = createMedia;
    createMedia = options => {
      options.preRun.push(module => {
        const peak = new Int32Array(require('node:worker_threads').getEnvironmentData('amovie-thread-peak'));
        const getNewWorker = module.PThread.getNewWorker;
        module.PThread.getNewWorker = function(...args) {
          const worker = getNewWorker.apply(this, args);
          if (worker) Atomics.store(peak, 0, Math.max(Atomics.load(peak, 0), this.runningWorkers.length + 1));
          return worker;
        };
      });
      return originalCreateMedia(options);
    };
  ` });
  const peaks: number[] = [];
  for (const threads of [1, 2]) {
    peak.fill(0);
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/fixture", flac);
    let stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-filter_complex",
        `amovie=filename=/fixture:dec_threads=${threads}[out]`, "-map", "[out]", "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), pcm);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/fixture")), flac);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
    peaks.push(Atomics.load(peak, 0));
  }
  assert.ok(peaks[0]! > 0, "worker dispatch was observed");
  assert.equal(peaks[1], peaks[0]! + 2, "two FLAC decoder workers must be scheduled");
  assert.ok(peaks[1]! <= 8, "decoder workers share the bounded pthread pool");
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled threaded amovie stops active decoding on ${stop}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/fixture", flac);
    const controller = new AbortController();
    const reason = new Error(`stop threaded amovie: ${stop}`);
    let writes = 0, reserved = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-filter_complex",
        "amovie=filename=/fixture:dec_threads=2:loop=0[out]", "-map", "[out]", "-f", "s16le", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      stderr: { async write() {} },
      checkBudget() { if (stop === "budget" && writes) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.equal(writes, 1);
    assert.equal(reserved, 0);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/fixture")), flac);
  });
}

test("bundled threaded amovie rejects memory exhaustion before worker allocation", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/fixture", flac);
  const reason = new Error("amovie decoder memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-filter_complex",
      "amovie=/fixture:dec_threads=2[out]", "-map", "[out]", "-f", "s16le", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() { assert.fail("output after memory refusal"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes > 64); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
  await assert.rejects(readFuseFile(fs, "/out"), { code: "ENOENT" });
});
