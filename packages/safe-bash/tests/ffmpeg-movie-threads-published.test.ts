import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { setEnvironmentData } from "node:worker_threads";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-movie-threads.json" with { type: "json" };

// FFmpeg 7.0.2: twenty 16x16 FFV1 frames. Both decoder thread counts
// produce the same 5120 bytes; only dec_threads=2 starts two decoder workers.
const input = inflateSync(Buffer.from(fixture.input, "base64"));
const expected = inflateSync(Buffer.from(fixture.expected, "base64"));
const threads = new Int32Array(new SharedArrayBuffer(4));
let originalSource: string;
before(async () => {
  const [runtime] = await preloadFfmpegWasm();
  originalSource = runtime.source;
  setEnvironmentData("movie-test-threads", threads.buffer);
  Object.assign(runtime, { source: `
    // Skip realtime pacing without timing assertions or sleeping in tests.
    let monotonic = 0;
    Object.defineProperty(performance, 'now', { value: () => monotonic++ * 1000 });
  ` + originalSource + `
    const initializeMovieRuntime = createMedia;
    createMedia = async options => {
      const threadCount = new Int32Array(require('node:worker_threads').getEnvironmentData('movie-test-threads'));
      const module = await initializeMovieRuntime(options);
      const callMain = module.callMain;
      module.callMain = args => {
        const stream = module.FS.getStream(2);
        const write = stream.stream_ops.write;
        stream.stream_ops.write = (...args) => {
          Atomics.store(threadCount, 0, module.PThread.runningWorkers.length);
          return write(...args);
        };
        return callMain(args);
      };
      return module;
    };
  ` });
});
after(async () => {
  const [runtime] = await preloadFfmpegWasm();
  Object.assign(runtime, { source: originalSource });
  setEnvironmentData("movie-test-threads", undefined);
});

for (const stop of ["complete", "cancel", "cpu"] as const) {
  test(`bundled movie dec_threads preserves decoder scheduling on ${stop}`, async t => {
    const counts: number[] = [];
    for (const recorded of fixture.cases) {
      threads.fill(0);
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await writeFuseFile(fs, "/fixture", input);
      const controller = new AbortController();
      const reason = new Error(`movie ${stop}`);
      let stderr = "", pending = "", reserved = 0, peak = 0, checks = 0;
      const frameThreads: number[] = [];
      const execution = Promise.resolve(createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-cpucount", "1", "-filter_complex_threads", "1",
          ...recorded.args.map(arg => arg.replace(",realtime", ",showinfo,realtime")), "-v", "info"],
        fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        stdin: (async function* () {})(),
        stdout: { async write() { assert.fail("unexpected stdout"); } },
        stderr: { async write(bytes) {
          const text = new TextDecoder().decode(bytes);
          stderr += text;
          const lines = (pending + text).split("\n");
          pending = lines.pop()!;
          for (const line of lines) {
            if (line.includes("[Parsed_showinfo_") && line.includes(" n:")) {
              frameThreads.push(Atomics.load(threads, 0));
              if (stop === "cancel") controller.abort(reason);
            }
          }
        } },
        checkBudget() { checks++; if (stop === "cpu" && frameThreads.length) throw reason; },
        memoryBudget: { reserve(bytes) {
          reserved += bytes;
          peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        } }
      }));
      if (stop === "complete") {
        assert.equal((await execution).exitCode, 0, stderr);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
        assert.equal(frameThreads.length, 20, stderr);
      } else {
        await assert.rejects(execution, error => error === reason);
        assert.equal(frameThreads.length, 1, stderr);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/fixture")), input);
      assert.ok(checks > 1);
      assert.ok(peak > input.length && peak <= 514 * 1024 * 1024, "bounded runtime and transfer memory");
      assert.equal(reserved, 0);
      assert.ok(frameThreads.every(count => count <= 8), "bounded pthread pool");
      counts.push(frameThreads[0]!);
    }
    // Compare active pthreads at the first decoded frame, before output workers
    // start. Exclude the eight preallocated host workers and graph-probing jobs.
    assert.ok(counts[0]! > 0);
    assert.equal(counts[1], counts[0]! + 2, `active pthreads: ${counts}`);
  });
}
