import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { encodeWav } from "@poe-code/audio-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Source-qualified against FFmpeg n7.1 libavfilter/f_streamselect.c:
// init creates one output per map entry; process_frame routes input map[i] to output i.
const fixture = { sampleRate: 48000, samples: 48000, channels: 2, inputs: [1000, 2000] };
async function run(graph: string, options = {}, signal = new AbortController().signal, checkBudget?: () => void) {
  const volume = Volume.fromJSON({ "/out": "keep" });
  for (const [index, value] of fixture.inputs.entries()) {
    volume.writeFileSync(`/in${index}.wav`, encodeWav({ sampleRate: fixture.sampleRate,
      channels: Array.from({ length: fixture.channels }, () => new Float64Array(fixture.samples).fill(value / 32768)) }));
  }
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    args: ["-v", "error", "-y", "-i", "/in0.wav", "-i", "/in1.wav",
      "-filter_complex", graph, "-map", "[out]", "-f", "s16le", "/out"],
    cwd: "/", env: {}, signal, checkBudget,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { result, volume, stderr };
}

for (const [graph, value] of [
  ["[0:a][1:a]astreamselect=inputs=2:map='1 0'[out][skip];[skip]anullsink", 2000],
  ["[0:a][1:a]astreamselect@route=2:1\\ 0[skip][out];[skip]anullsink", 1000],
  ["astreamselect=map='1 0'[left][right];[left]volume=0.5[a];[a][right]amerge[out]", 1000],
  ["[0:a][1:a]astreamselect=map='0x1 00'[skip][out];[skip]anullsink", 1000],
] as const) {
  it(`routes distinct astreamselect outputs: ${graph}`, async () => {
    const { result, volume, stderr } = await run(graph);
    assert.equal(result.exitCode, 0, stderr);
    const bytes = volume.readFileSync("/out") as Buffer;
    const channels = graph.includes("amerge") ? 4 : fixture.channels;
    assert.equal(bytes.length, fixture.samples * channels * 2);
    for (let i = 0; i < bytes.length; i += 2) assert.equal(bytes.readInt16LE(i), value);
  });
}

for (const map of ["1 2", "-1 0", "0 1 0"]) {
  it(`rejects invalid astreamselect map ${map} without replacing output`, async () => {
    const { result, volume } = await run(`astreamselect=map='${map}'[out][skip];[skip]anullsink`);
    assert.equal(result.exitCode, 1);
    assert.equal(volume.readFileSync("/out", "utf8"), "keep");
  });
}

it("lists astreamselect with dynamic outputs in synchronous and asynchronous ffmpeg", async () => {
  const sync = evalSyncFfmpeg(["-filters"])!;
  assert.ok(sync.split("\n").find(line => line.includes("astreamselect"))?.includes("N->N"));
  let stdout = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-filters"], cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write() {} }
  } as never, new Volume());
  assert.equal(result.exitCode, 0);
  assert.equal(stdout, sync);
});

it("bounds multiple-output memory and CPU and honors cancellation", async () => {
  const graph = "astreamselect=map='1 0'[out][skip];[skip]anullsink";
  const { result, volume, stderr } = await run(graph, { limits: { maxMemoryBytes: 1024 } });
  assert.equal(result.exitCode, 1);
  assert.ok(stderr.includes("maxMemoryBytes"));
  assert.equal(volume.readFileSync("/out", "utf8"), "keep");
  await assert.rejects(run(graph, { limits: { maxCpuMs: -1 } }), /maxCpuMs/);
  const reason = new DOMException("cancel stream selection", "AbortError");
  const controller = new AbortController();
  let checkpoints = 0;
  await assert.rejects(run(graph, {}, controller.signal, () => {
    if (++checkpoints === 8) controller.abort(reason);
  }), error => error === reason);
  assert.ok(checkpoints >= 8);
});

it("defers complex graphs from synchronous execution without writing", () => {
  let written = false;
  assert.equal(evalSyncFfmpeg(["-i", "/a.wav", "-i", "/b.wav", "-filter_complex",
    "astreamselect=map='1 0'[out][skip];[skip]anullsink", "-map", "[out]", "-f", "s16le", "/out"],
  undefined, () => undefined, () => { written = true; return true; }), undefined);
  assert.equal(written, false);
});
