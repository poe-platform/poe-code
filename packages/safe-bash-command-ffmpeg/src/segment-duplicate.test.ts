import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";
import { parseVideoSegmentGraph, partitionVideoSegments } from "./video-segment.js";

// FFmpeg n7 f_segment.c routes across every reached boundary before forwarding
// a frame. The recordings cover nonempty pads only; empty-file muxing is not an oracle.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/segment-duplicate.json.gz", import.meta.url))).toString()) as {
  inputHex: string; width: number; height: number; partition: number[][];
  cases: { name: string; args: string[]; selected: number }[];
};

for (const entry of fixture.cases) {
  it(entry.name, async () => {
    const input = Buffer.from(fixture.inputHex, "hex");
    const files = new Map<string, Uint8Array>([["/in", input]]);
    let stderr = "";
    const result = await executeWithFiles(createFfmpegCommand(), {
      command: "ffmpeg", args: entry.args, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, files);
    assert.equal(result.exitCode, 0, stderr);
    const size = fixture.width * fixture.height;
    assert.deepEqual(Buffer.from(files.get("/out")!), Buffer.concat(
      fixture.partition[entry.selected]!.map(index => input.subarray(index * size, (index + 1) * size))));
  });
}

it("keeps empty pads and shares frame data across the complete recorded partition", async () => {
  const input = Buffer.from(fixture.inputHex, "hex");
  const size = fixture.width * fixture.height;
  const frames: MediaVideoFrame[] = Array.from({ length: 24 }, (_, index) => ({
    width: fixture.width, height: fixture.height, data: input.subarray(index * size, (index + 1) * size),
    ptsSeconds: index / 4, durationSeconds: 0.25, keyframe: true
  }));
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 288 });
  const pads = await partitionVideoSegments(frames, [0, 2, 2], budget);
  assert.deepEqual(pads.map(pad => pad.map(frame => frames.indexOf(frame))), fixture.partition);
  assert.equal(budget.getStats().currentMemoryBytes, 288);
  for (const pad of pads) for (const frame of pad) assert.equal(frame.data, frames[frame.ptsSeconds * 4]!.data);
  await assert.rejects(partitionVideoSegments(frames, [0, 2, 2], new MediaBudgetTracker({ maxMemoryBytes: 287 })),
    { limitName: "maxMemoryBytes" });
  await assert.rejects(partitionVideoSegments(frames, [0, 2, 2], new MediaBudgetTracker({ maxCpuMs: -1 })),
    { limitName: "maxCpuMs" });
});

it("honors cancellation while crossing repeated boundaries and releases retained references", async () => {
  const controller = new AbortController();
  const reason = new Error("stop crossing boundaries");
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 2) controller.abort(reason); };
  const frames = [{ width: 1, height: 1, data: new Uint8Array(4), ptsSeconds: 0, durationSeconds: 1, keyframe: true }];
  await assert.rejects(partitionVideoSegments(frames, Array<number>(2048).fill(0), budget, controller.signal), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("evaluates the prefix once for separately mapped nonempty pads", async () => {
  const input = Buffer.from(fixture.inputHex, "hex");
  const files = new Map<string, Uint8Array>([["/in", input]]);
  let stderr = "";
  const args = fixture.cases[0]!.args.slice(0, fixture.cases[0]!.args.indexOf("-filter_complex"));
  const result = await executeWithFiles(createFfmpegCommand(), {
    command: "ffmpeg", args: [...args, "-filter_complex",
      "[0:v]showinfo,segment=frames=0|2|2[s0][s1][s2][s3];[s0]nullsink;[s2]nullsink",
      ...[1, 3].flatMap(pad => ["-map", `[s${pad}]`, "-fps_mode", "passthrough", "-pix_fmt", "gray", "-f", "rawvideo", `/out${pad}`])],
    cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, files);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr.split("\n").filter(line => line.includes(" n:")).length, 24, stderr);
  assert.deepEqual(Buffer.from(files.get("/out1")!), input.subarray(0, 2 * fixture.width * fixture.height));
  assert.deepEqual(Buffer.from(files.get("/out3")!), input.subarray(2 * fixture.width * fixture.height));
});

it("cancels from a consumed branch before writing the selected output and releases reservations", async () => {
  const files = new Map<string, Uint8Array>([["/in", Buffer.from(fixture.inputHex, "hex")]]);
  const controller = new AbortController();
  const reason = new Error("stop consumed branch");
  let retained = 0;
  const args = [...fixture.cases[1]!.args];
  args[args.indexOf("-filter_complex") + 1] = "[0:v]segment=frames=0|2|2[a][b][c][s3];[a]nullsink;[b]showinfo,nullsink;[c]nullsink";
  await assert.rejects(executeWithFiles(createFfmpegCommand(), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal: controller.signal,
    memoryBudget: { reserve(bytes) { retained += bytes; return () => { retained -= bytes; }; } },
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { if (new TextDecoder().decode(bytes).includes(" n:")) controller.abort(reason); } }
  }, files), error => error === reason);
  assert.equal(files.has("/out"), false);
  assert.equal(retained, 0);
});

for (const graph of [
  "[0:v]segment=frames=0|2|2[a][b]",
  "[0:v]segment=frames=0|2|2[a][b][c][d];[a]nullsink;[b]nullsink;[c]nullsink;[c]nullsink",
  "[0:v]segment=frames=0|2|2[a][b][c][d];[a]nullsink;[c]nullsink"
]) {
  it(`rejects incomplete or reused segment pads: ${graph}`, () => {
    assert.throws(() => parseVideoSegmentGraph(graph, new Set(["[d]"])), /segment:/);
  });
}
