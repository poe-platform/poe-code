import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createGeq } from "./geq.js";
import { createFfmpegCommand } from "./index.js";

// FFmpeg 7.0.2 recordings: independent registers for 1, 2 and 4 row slices.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/geq-yuv420p-slices.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; inputHex: string; nativeHex: string;
}[];
for (const fixture of cases) {
  test(`geq YUV420P matches recorded ${fixture.name}`, async () => {
    for (let repeat = 0; repeat < 3; repeat++) {
      const fs = createMemoryFuseFileSystem();
      try {
        const input = Buffer.from(fixture.inputHex, "hex");
        await writeFuseFile(fs, "/in", input);
        let stderr = "";
        let reserved = 0;
        let checks = 0;
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
          signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
          stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          checkBudget() { checks++; },
          memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(fixture.nativeHex, "hex"));
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
        assert.ok(checks > 1);
        assert.equal(reserved, 0);
      } finally {
        await fs.destroy();
      }
    }
  });
}

test("geq bounds slices to each plane's useful rows and keeps subsampled lookups exact", async () => {
  const width = 3, height = 5;
  const data = new Uint8Array(width * height * 4);
  const pixels = Uint8Array.from([...Array(15).fill(64), 10, 11, 12, 13, 14, 15, 20, 21, 22, 23, 24, 25]);
  const frame = { width, height, data, ptsSeconds: 1.5, durationSeconds: 0.25, keyframe: false,
    native: { width, height, pixels, rgba: data, format: 0, colorspace: 5, fullRange: 0 } };
  const before = structuredClone(frame);
  for (const [threads, expected] of [
    [2, [1, 2, 3, 4, 5, 6, 1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 13, 13, 15, 17, 19]],
    [2147483647, [1, 2, 3, 1, 2, 3, 1, 2, 3, 1, 2, 3, 1, 2, 3, 11, 13, 13, 15, 15, 17]]
  ] as const) {
    const expression = "lum=st(0,ld(0)+1):cb=p(X,Y)+st(0,ld(0)+1):cr=p(X,Y)+ld(0)+W+H+SW*3+SH*5:i=nearest";
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 167 });
    const output = await createGeq(expression, "yuv420p", budget, undefined, threads)(frame, 0);
    assert.deepEqual([...output.native!.pixels], [...expected, 30, 31, 32, 33, 34, 35]);
    assert.deepEqual(frame, before);
    assert.equal(output.native!.rgba, output.data);
    assert.equal(output.ptsSeconds, frame.ptsSeconds);
    assert.equal(output.durationSeconds, frame.durationSeconds);
    assert.equal(output.keyframe, frame.keyframe);
    assert.equal(budget.getStats().currentMemoryBytes, 87);
    assert.equal(budget.getStats().peakMemoryBytes, 167);
    const limited = new MediaBudgetTracker({ maxMemoryBytes: 166 });
    await assert.rejects(createGeq(expression, "yuv420p", limited, undefined, threads)(frame, 0), /maxMemoryBytes/);
  }
  await assert.rejects(createGeq("lum=0", "yuv420p", new MediaBudgetTracker())({ ...frame, data: data.slice() }, 0), /retained/);
});

test("geq releases YUV420P output and scratch on cancellation, CPU limits and invalid expressions", async () => {
  const width = 64, height = 64;
  const data = new Uint8Array(width * height * 4);
  const frame = { width, height, data, ptsSeconds: 0, durationSeconds: 1, keyframe: true,
    native: { width, height, pixels: new Uint8Array(width * height * 3 / 2), rgba: data,
      format: 0, colorspace: 5, fullRange: 0 } };
  const expression = "lum=st(0,ld(0)+1):cb=128:cr=128";
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 4) throw new Error("CPU limit"); };
  await assert.rejects(createGeq(expression, "yuv420p", budget, undefined, 4)(frame, 0), /CPU limit/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
  const controller = new AbortController();
  const cancelled = new MediaBudgetTracker();
  const pending = createGeq(expression, "yuv420p", cancelled, controller.signal, 4)(frame, 0);
  controller.abort(new Error("stop geq"));
  await assert.rejects(pending, /stop geq/);
  assert.equal(cancelled.getStats().currentMemoryBytes, 0);
  const invalid = new MediaBudgetTracker();
  await assert.rejects(createGeq("lum=0:cb=0:cr=unknown(X,Y)", "yuv420p", invalid, undefined, 4)(frame, 0), /expression/);
  assert.equal(invalid.getStats().currentMemoryBytes, 0);
});

test("simple and complex geq graphs select their own global slice counts", async () => {
  for (const complex of [false, true]) {
    const fixture = cases[complex ? 5 : 1]!;
    const args = ["-filter_threads", "2", "-filter_complex_threads", "4", ...fixture.args.slice(4)];
    // Global options also apply when they appear after the input and graph.
    args.push(...args.splice(0, 4));
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args, fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(fixture.nativeHex, "hex"));
    } finally {
      await fs.destroy();
    }
  }
});

test("geq caps large frames at FFmpeg's 32 slices", async () => {
  const width = 2, height = 64;
  const data = new Uint8Array(width * height * 4);
  const frame = { width, height, data, ptsSeconds: 0, durationSeconds: 1, keyframe: true,
    native: { width, height, pixels: new Uint8Array(width * height * 3 / 2), rgba: data,
      format: 0, colorspace: 5, fullRange: 0 } };
  const output = await createGeq("lum=st(0,ld(0)+1):cb=128:cr=128", "yuv420p",
    new MediaBudgetTracker(), undefined, 64)(frame, 0);
  assert.deepEqual([...output.native!.pixels.subarray(0, 128)], Array.from({ length: 128 }, (_, i) => i % 4 + 1));
  assert.deepEqual([...output.native!.pixels.subarray(128)], Array(64).fill(128));
});

test("invalid filter thread counts fail before producing output", async () => {
  for (const option of ["-filter_threads", "-filter_complex_threads"]) {
    for (const value of ["-1", "1.5", "2147483648", "NaN", ""]) {
      const fs = createMemoryFuseFileSystem();
      try {
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: [option, value], fs, cwd: "/", env: {},
          signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
          stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 1);
        assert.ok(stderr.includes(`${option} requires an integer`), stderr);
      } finally {
        await fs.destroy();
      }
    }
  }
});
