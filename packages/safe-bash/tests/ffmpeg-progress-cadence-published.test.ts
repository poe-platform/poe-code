import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { getEnvironmentData, setEnvironmentData } from "node:worker_threads";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2: 20 PCM chunks of 8192 bytes, 20 ms apart. A 40 ms
// stats_period reports before EOF; 4 s reports only end. Both retain all bytes.
test("bundled FFmpeg progress cadence and lifetime", async t => {
  const [runtime] = await preloadFfmpegWasm();
  const source = runtime.source;
  const clock = new Int32Array(new SharedArrayBuffer(4));
  const previousClock = getEnvironmentData("ffmpeg-progress-clock");
  setEnvironmentData("ffmpeg-progress-clock", clock.buffer);
  // FFmpeg's clock lives in its pthreads. Share a controlled clock with all
  // workers so a slow host cannot turn the 400 ms input into a 4 s report.
  Object.defineProperty(runtime, "source", { value: `
    const progressClock = new Int32Array(require('node:worker_threads').getEnvironmentData('ffmpeg-progress-clock'));
    Object.defineProperty(performance, 'timeOrigin', {value: 1700000000000});
    Object.defineProperty(performance, 'now', {value: () => Atomics.load(progressClock, 0)});
    Date.now = () => 1700000000000 + Atomics.load(progressClock, 0);
  ` + source });
  t.after(() => {
    Object.defineProperty(runtime, "source", { value: source });
    setEnvironmentData("ffmpeg-progress-clock", previousClock);
  });

  for (const mode of ["40ms", "4s", "cancel", "sink", "cpu", "memory"]) {
    await t.test(mode, async t => {
      Atomics.store(clock, 0, 0);
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const controller = new AbortController();
      const reason = new Error(`progress ${mode}`);
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]);
      const chunk = Uint8Array.from({ length: 8192 }, (_, i) => i % 256);
      let eof = false, closed = false, reserved = 0, checks = 0;
      let outputSize = 0, inputChunks = 0, reports = 0, earlyReports = 0;
      let stderr = "", blocked = false;
      const execution = Promise.resolve(createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-hide_banner", "-v", "error", "-nostats",
          "-stats_period", mode === "4s" ? "4s" : "40ms", "-progress", "pipe:2",
          "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "pipe:0", "-f", "s16le", "pipe:1"],
        fs, cwd: "/", env: {}, signal,
        stdin: (async function* () {
          try {
            for (let i = 0; i < 20; i++) {
              // Allow the native pthread condition wait to wake; assertions use
              // the shared clock and events, never an exact wall-clock count.
              if (mode !== "4s") await setTimeout(20, undefined, { signal });
              Atomics.add(clock, 0, 20);
              inputChunks++;
              yield chunk;
            }
            eof = true;
          } finally { closed = true; }
        })(),
        stdout: { async write(bytes) {
          assert.equal(blocked, false, "media output waits for the progress sink");
          for (const byte of bytes) assert.equal(byte, outputSize++ % 256);
        } },
        stderr: { async write(bytes) {
          assert.equal(blocked, false, "progress writes must not overlap");
          const text = new TextDecoder().decode(bytes);
          stderr += text;
          if (!text.includes("progress=continue")) return;
          reports++;
          if (!eof) earlyReports++;
          if (reports !== 1) return;
          if (mode === "sink") throw reason;
          if (mode === "cancel") {
            controller.abort(reason);
            return;
          }
          if (mode === "40ms") {
            blocked = true;
            const reads = inputChunks;
            await setTimeout(20);
            assert.equal(inputChunks, reads, "backpressure reaches input acquisition");
            blocked = false;
          }
        } },
        checkBudget() {
          checks++;
          if (mode === "cpu" && reports > 0) throw reason;
        },
        memoryBudget: { reserve(bytes) {
          if (mode === "memory") throw reason;
          reserved += bytes;
          return () => { reserved -= bytes; };
        } }
      }));
      if (mode === "40ms" || mode === "4s") {
        assert.equal((await execution).exitCode, 0, stderr);
        assert.equal(outputSize, 163840);
        assert.equal(eof, true);
        assert.equal(stderr.split("progress=end\n").length - 1, 1);
        assert.ok(stderr.endsWith("progress=end\n"));
        assert.ok(stderr.includes("total_size=163840\n"));
        assert.ok(stderr.includes("out_time_us=10240000\n"));
        if (mode === "40ms") assert.ok(earlyReports > 0, "intermediate progress precedes EOF");
        else assert.equal(reports, 0);
      } else {
        await assert.rejects(execution, error => error === reason);
        assert.equal(stderr.includes("progress=end"), false);
        assert.equal(eof, false);
        assert.equal(reports, mode === "memory" ? 0 : 1);
      }
      assert.equal(closed, mode !== "memory");
      assert.equal(reserved, 0);
      assert.ok(checks > 0);
    });
  }
});
