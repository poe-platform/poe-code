import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 returns the original bytes, or reverses each row with hflip.
const input = Buffer.from(Array.from({ length: 3 * 256 }, (_, i) => (41 * i + 31) % 256));
const flipped = Buffer.from(Array.from(input, (_, i) => input[i - i % 16 + 15 - i % 16]!));

async function run(graph: string, options?: FfmpegCommandsOptions, checkBudget?: () => void,
  signal = new AbortController().signal, maps = ["[main]"]) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: ["-y", "-v", "error", "-f", "rawvideo", "-pixel_format", "gray",
      "-video_size", "16x16", "-i", "/in", "-filter_complex", graph,
      ...maps.flatMap(map => ["-map", map]), "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal, ...(checkBudget ? { checkBudget } : {}),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { ...result, stderr, output: volume.readFileSync("/out") };
}

for (const [graph, expected] of [
  ["[0]split[main][side];[side]nullsink", input],
  ["[0:v]split=2[side][main];[side]nullsink", input],
  ["[0:v]split=2[side][keep];[side]nullsink;[keep]hflip[main]", flipped],
  ["[0:v]split[keep][side];[keep]hflip[main];[side]nullsink", flipped],
  ["[keep]hflip[main];[side]nullsink;[0:v:0]split@fork=outputs=2[side][keep]", flipped],
  ["[0:v]hflip,split[main][side];[side]nullsink@discard", flipped],
  ["[0:v]split[keep][side];[side]nullsink;[keep]hflip[mid];[mid]hflip[main]", input],
  ["[0:v]select='lt(n,2)',split[main][side];[side]nullsink", input.subarray(0, 512)]
] as const) {
  it(`routes a split with a discarded video branch: ${graph}`, async () => {
    const result = await run(graph);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.output, expected);
  });
}

for (const graph of [
  "[0:v]split[main][main];[main]nullsink",
  "[0:v]split[main][side];[missing]nullsink",
  "[0:v]split[main][side];[side]nullsink;[side]nullsink",
  "[0:v]split[main][side];[side]nullsink[extra]",
  "[0:v]split[main][side];[side]nullsink=bad",
  "[0:v]split[main][side];[side]nullsink=bad=",
  "[0:v]split=3[main][side];[side]nullsink",
  "[0:v]split[main][side]",
  "[0:v]split[keep][side];[side]nullsink;[keep]hflip[missing]",
  "[0:v]split[main][side];[side]nullsink;[missing]null[extra]",
  "[0:v]split[main][side];[side]no_such_filter,nullsink",
  "[0:v]split[main][side];[side]nullsink;[main]hflip[extra]"
]) {
  it(`rejects invalid split wiring without replacing output: ${graph}`, async () => {
    const result = await run(graph);
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.output.toString(), "KEEP");
  });
}

it("rejects mapping a consumed split output or mapping the same output twice", async () => {
  for (const maps of [["[side]"], ["[main]", "[main]"]]) {
    const result = await run("[0:v]split[main][side];[side]nullsink", undefined, undefined, undefined, maps);
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.output.toString(), "KEEP");
  }
});

it("does not retain pixels for the discarded branch", async () => {
  const peaks: number[] = [];
  for (const graph of ["[0:v]hflip[main]", "[0:v]split[keep][side];[side]nullsink;[keep]hflip[main]"]) {
    const result = await run(graph, { onMetrics: metrics => { peaks.push(metrics.peakMemoryBytes); } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, flipped);
  }
  assert.equal(peaks.length, 2);
  assert.equal(peaks[1], peaks[0]);
});

it("keeps memory limits, CPU checks and cancellation on the selected branch", async () => {
  const graph = "[0:v]split[keep][side];[side]nullsink;[keep]hflip[main]";
  const limited = await run(graph, { limits: { maxMemoryBytes: 1024 } });
  assert.notEqual(limited.exitCode, 0);
  assert.equal(limited.output.toString(), "KEEP");
  assert.ok(limited.stderr.includes("maxMemoryBytes"), limited.stderr);
  await assert.rejects(run(graph, { limits: { maxCpuMs: -1 } }), { limitName: "maxCpuMs" });
  for (const cancel of [false, true]) {
    const controller = new AbortController();
    const reason = new Error("stop video branch");
    let checks = 0;
    await assert.rejects(run(graph, undefined, () => {
      if (++checks !== 4) return;
      if (cancel) controller.abort(reason);
      else throw reason;
    }, controller.signal), error => error === reason);
    assert.ok(checks >= 4);
  }
});
