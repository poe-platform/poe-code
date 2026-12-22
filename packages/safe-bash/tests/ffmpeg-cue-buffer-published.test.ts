import assert from "node:assert/strict";
import { setEnvironmentData } from "node:worker_threads";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2: 40 gray 4x4 frames at 20 fps, with a cue 650 ms away.
// The native recordings read one frame for buffer=0 and six for buffer=0.25.
const input = Buffer.from(Array.from({ length: 640 }, (_, i) => (Math.floor(i / 16) * 13 + i % 16 * 3) % 256));
const epoch = 1800000000000;

for (const [buffer, readAhead] of [[0, 1], [0.25, 6]] as const) {
  for (const stop of ["complete", "cancel", "budget"]) {
    test(`bundled cue buffer=${buffer} reads ${readAhead} frames before ${stop}`, async t => {
      const [runtime] = await preloadFfmpegWasm();
      const source = runtime.source;
      const clock = new Int32Array(new SharedArrayBuffer(8));
      setEnvironmentData("ffmpeg-cue-clock", clock.buffer);
      // Share a controlled clock with every pthread. Advance monotonic time on
      // reads so av_usleep yields without waiting for the real cue deadline.
      Object.assign(runtime, { source: `
        const cueClock = new Int32Array(require('node:worker_threads').getEnvironmentData('ffmpeg-cue-clock'));
        Date.now = () => ${epoch} + Atomics.load(cueClock, 0);
        Object.defineProperty(performance, 'now', { value: () => Atomics.add(cueClock, 1, 1000) });
      ` + source });
      t.after(() => { Object.assign(runtime, { source }); setEnvironmentData("ffmpeg-cue-clock", undefined); });
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await writeFuseFile(fs, "/in", input);
      await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
      const controller = new AbortController();
      const reason = new Error(`stop cue: ${stop}`);
      let frames = 0;
      let queued: number | undefined;
      let reserved = 0;
      let previousFrames = 0;
      let stable = 0;
      // Observe the stalled upstream across host turns while wall time remains
      // frozen; releasing the cue never depends on the machine reaching 650 ms.
      const interval = setInterval(() => {
        stable = frames >= readAhead && frames === previousFrames ? stable + 1 : 0;
        previousFrames = frames;
        if (queued === undefined && stable === 3) {
          queued = frames;
          if (stop === "complete") Atomics.store(clock, 0, 650);
          if (stop === "cancel") controller.abort(reason);
        }
      }, 10);
      t.after(() => clearInterval(interval));
      let stderr = "";
      let pending = "";
      const execution = Promise.resolve(createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-y", "-v", "info", "-f", "rawvideo", "-pixel_format", "gray",
          "-video_size", "4x4", "-framerate", "20", "-i", "/in", "-vf",
          `showinfo,cue=cue=${epoch * 1000 + 650000}:buffer=${buffer}`, "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) {
          const text = new TextDecoder().decode(bytes);
          stderr += text;
          pending += text;
          const lines = pending.split("\n");
          pending = lines.pop()!;
          for (const line of lines) {
            if (line.includes("Parsed_showinfo") && line.includes(" n:")) {
              frames++;
            }
          }
        } },
        checkBudget() { if (stop === "budget" && queued !== undefined) throw reason; },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      }));
      if (stop === "complete") {
        assert.equal((await execution).exitCode, 0, stderr);
        assert.equal(frames, 40);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
      } else {
        await assert.rejects(execution, error => error === reason);
        assert.equal(frames, readAhead);
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "KEEP");
      }
      assert.equal(queued, readAhead);
      assert.equal(reserved, 0);
    });
  }
}

for (const buffer of [0, 0.25]) {
  for (const resource of ["cpu", "memory"]) {
    test(`bundled cue buffer=${buffer} rejects exhausted ${resource} before output`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await writeFuseFile(fs, "/in", input);
      await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
      const reason = new Error(`${resource} budget exhausted`);
      let allocations = 0;
      t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
        construct(target, args) { allocations++; return Reflect.construct(target, args); }
      }));
      await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-y", "-v", "error", "-f", "rawvideo", "-pixel_format", "gray",
          "-video_size", "4x4", "-framerate", "20", "-i", "/in", "-vf",
          `showinfo,cue=cue=${epoch * 1000 + 650000}:buffer=${buffer}`, "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() { assert.fail("output after budget rejection"); } },
        stderr: { async write() {} },
        checkBudget() { if (resource === "cpu") throw reason; },
        memoryBudget: { reserve(bytes) { assert.ok(bytes > 64); throw reason; } }
      })), error => error === reason);
      assert.equal(allocations, 0);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "KEEP");
    });
  }
}
