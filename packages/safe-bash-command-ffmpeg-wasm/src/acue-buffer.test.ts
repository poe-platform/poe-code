/// <reference lib="es2024" />
import assert from "node:assert/strict";
import { after, before, test, type TestContext } from "node:test";
import { setEnvironmentData } from "node:worker_threads";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";
import fixture from "./fixtures/acue-buffer.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: two seconds of 8 kHz mono PCM, framed at 500 samples.
// Both buffers preserve every input byte and the same 32 frame diagnostics.
const input = inflateSync(Buffer.from(fixture.input, "base64"));
const clock = new Int32Array(new SharedArrayBuffer(8));
let originalSource: string;
before(async () => {
  const [runtime] = await preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url));
  originalSource = runtime.source;
  setEnvironmentData("acue-test-clock", clock.buffer);
  // All pthreads inherit this clock. Advance monotonic reads to skip native
  // usleep, while keeping the cue's Unix clock under the test's control.
  Object.assign(runtime, { source: `
    const testClock = new Int32Array(require('node:worker_threads').getEnvironmentData('acue-test-clock'));
    Date.now = () => {
      Atomics.add(testClock, 1, 1);
      Atomics.notify(testClock, 1);
      return 1800000000000 + Atomics.load(testClock, 0);
    };
    let monotonic = 0;
    Object.defineProperty(performance, 'now', { value: () => monotonic++ * 1000 });
  ` + originalSource });
});
after(async () => {
  const [runtime] = await preloadFfmpegWasm();
  Object.assign(runtime, { source: originalSource });
  setEnvironmentData("acue-test-clock", undefined);
});

async function start(t: TestContext, args: string[], stop?: "cpu" | "memory") {
  clock.fill(0);
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input);
  const controller = new AbortController();
  const reason = new Error(`acue ${stop ?? "cancel"}`);
  const firstFrame = Promise.withResolvers<void>();
  const frames: string[] = [];
  let stderr = "", pending = "", reserved = 0, checks = 0, outputBytes = 0;
  let rejectBudget = stop === "cpu";
  const execution = Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-nostats", ...args.map(arg => arg.replace("CUE", "1800000000650000"))],
    fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { outputBytes += bytes.length; } },
    stderr: { async write(bytes) {
      const text = new TextDecoder().decode(bytes);
      stderr += text;
      const lines = (pending + text).split("\n");
      pending = lines.pop()!;
      for (const line of lines) {
        const prefix = line.indexOf("[Parsed_ashowinfo_");
        if (prefix < 0) continue;
        frames.push(line.slice(line.indexOf("] ", prefix) + 2));
        firstFrame.resolve();
      }
    } },
    checkBudget() { checks++; if (rejectBudget) throw reason; },
    memoryBudget: { reserve(bytes) {
      if (stop === "memory" && bytes > 64) throw reason;
      reserved += bytes;
      return () => { reserved -= bytes; };
    } }
  }));
  t.after(async () => {
    controller.abort(reason);
    await execution.catch(() => {});
  });
  return {
    fs, frames, execution, controller, reason,
    stderr: () => stderr, reserved: () => reserved, checks: () => checks,
    outputBytes: () => outputBytes,
    rejectBudget() { rejectBudget = true; },
    async waiting() {
      await Promise.race([
        (async () => {
          await firstFrame.promise;
          // Observe repeated cue-clock polling, not a wall-clock delay or an
          // assumed number of upstream events. A filter pulling through EOF
          // instead of waiting fails the race below.
          const target = Atomics.load(clock, 1) + 256;
          for (;;) {
            const ticks = Atomics.load(clock, 1);
            if (ticks >= target) return;
            assert.notEqual(await Atomics.waitAsync(clock, 1, ticks, 1000).value, "timed-out");
          }
        })(),
        execution.then(result => assert.fail(`finished before cue: ${result.exitCode}\n${stderr}`))
      ]);
    }
  };
}

for (const recorded of fixture.cases) {
  test(`acue bounds read-ahead to ${recorded.readAhead} frames until its cue`, async t => {
    const run = await start(t, recorded.args);
    for (const elapsed of [0, 200, 649]) {
      Atomics.store(clock, 0, elapsed);
      await run.waiting();
      assert.equal(run.frames.length, recorded.readAhead);
      await assert.rejects(readFuseFile(run.fs, "/out"), { code: "ENOENT" });
    }
    Atomics.store(clock, 0, 650);
    assert.equal((await run.execution).exitCode, 0, run.stderr());
    assert.deepEqual(Buffer.from(await readFuseFile(run.fs, "/out")), input);
    assert.deepEqual(Buffer.from(await readFuseFile(run.fs, "/in")), input);
    assert.deepEqual(run.frames, fixture.frames);
    assert.ok(run.checks() > 1);
    assert.equal(run.reserved(), 0);
    assert.equal(run.outputBytes(), 0);
  });

  for (const stop of ["cancel", "budget"] as const) {
    test(`acue ${recorded.readAhead}-frame wait stops on ${stop}`, async t => {
      const run = await start(t, recorded.args);
      await run.waiting();
      assert.equal(run.frames.length, recorded.readAhead);
      if (stop === "cancel") run.controller.abort(run.reason);
      else run.rejectBudget();
      await assert.rejects(run.execution, error => error === run.reason);
      await assert.rejects(readFuseFile(run.fs, "/out"), { code: "ENOENT" });
      assert.equal(run.outputBytes(), 0);
      assert.equal(run.reserved(), 0);
    });
  }

  for (const stop of ["cpu", "memory"] as const) {
    test(`acue ${recorded.readAhead}-frame buffer rejects ${stop} exhaustion before output`, async t => {
      const run = await start(t, recorded.args, stop);
      await assert.rejects(run.execution, error => error === run.reason);
      assert.equal(run.frames.length, 0);
      await assert.rejects(readFuseFile(run.fs, "/out"), { code: "ENOENT" });
      assert.equal(run.outputBytes(), 0);
      assert.equal(run.reserved(), 0);
    });
  }
}
