import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { selectivecolor } from "./selectivecolor.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./fixtures/selectivecolor-blacks.json" with { type: "json" };

async function render(input: { format: string; size: string; data: string }, filter: string) {
  const volume = Volume.fromJSON({ "/in": Buffer.from(input.data, "base64"), "/out": "existing output" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", input.format,
      "-video_size", input.size, "-framerate", "4", "-i", "/in", "-vf", filter,
      "-fps_mode", "passthrough", "-pix_fmt", input.format, "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), Buffer.from(input.data, "base64"));
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

for (const [name, input] of Object.entries(reference.inputs)) {
  it(`preserves complete ${name} frames with the null control`, async () => {
    const result = await render(input, "null");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, Buffer.from(input.data, "base64"));
  });
}

for (const recording of reference.cases) {
  it(`matches FFmpeg 7.0.2 for ${recording.filter} ${recording.input}`, async () => {
    const input = reference.inputs[recording.input as keyof typeof reference.inputs];
    const result = await render(input, recording.filter);
    assert.equal(result.exitCode, 0, result.stderr);
    const [width, height] = input.size.split("x").map(Number);
    assert.equal(result.output.length / (width! * height! * (input.format === "rgba" ? 4 : 3)), 7);
    assert.deepEqual(result.output, Buffer.from(recording.expected, "base64"));
    if (input.format === "rgba") {
      const original = Buffer.from(input.data, "base64");
      for (let offset = 3; offset < original.length; offset += 4) assert.equal(result.output[offset], original[offset]);
    }
  });
}

function frame(data = new Uint8Array(256 * 256 * 4).fill(64)) {
  return { width: data.length / 4, height: 1, data,
    ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true };
}

it("weights blacks only when every RGB component is below 128", async () => {
  const input = frame(new Uint8Array([
    0, 0, 0, 1, 64, 64, 64, 2, 127, 127, 127, 3,
    128, 0, 0, 4, 0, 128, 0, 5, 0, 0, 128, 6, 255, 255, 255, 7
  ]));
  const [output] = await selectivecolor([input], "blacks=-1 -1 -1", new MediaBudgetTracker());
  assert.deepEqual(output!.data, new Uint8Array([
    255, 255, 255, 1, 159, 159, 159, 2, 128, 128, 128, 3,
    128, 0, 0, 4, 0, 128, 0, 5, 0, 0, 128, 6, 255, 255, 255, 7
  ]));
});

it("rounds halfway black contributions to even", async () => {
  const input = frame(new Uint8Array([0, 0, 0, 7, 1, 1, 1, 8]));
  const [output] = await selectivecolor([input], "blacks=-0.5", new MediaBudgetTracker());
  assert.deepEqual(output!.data, new Uint8Array([128, 0, 0, 7, 127, 1, 1, 8]));
});

it("combines independently clipped black and neutral corrections from the original pixel", async () => {
  const input = frame(new Uint8Array([64, 64, 64, 7]));
  const [output] = await selectivecolor([input], "blacks=-1:neutrals=1", new MediaBudgetTracker());
  assert.deepEqual(output!.data, new Uint8Array([127, 64, 64, 7]));
});

it("charges retained black frames before allocation and preserves source and timing", async t => {
  const input = frame(new Uint8Array([64, 64, 64, 7]));
  const scratchBytes = 9 * 4 * Float32Array.BYTES_PER_ELEMENT;
  const arrays = t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {}));
  await assert.rejects(selectivecolor([input], "blacks=1", new MediaBudgetTracker({ maxMemoryBytes: scratchBytes + 3 })),
    { limitName: "maxMemoryBytes" });
  assert.equal(arrays.mock.callCount(), 0);
  arrays.mock.restore();
  await assert.rejects(selectivecolor([input, input], "blacks=1", new MediaBudgetTracker({ maxMemoryBytes: scratchBytes + 7 })),
    { limitName: "maxMemoryBytes" });
  const budget = new MediaBudgetTracker({ maxMemoryBytes: scratchBytes + 8 });
  const outputs = await selectivecolor([input, input], "blacks=1", budget);
  assert.equal(budget.getStats().peakMemoryBytes, scratchBytes + 8);
  for (const output of outputs) {
    assert.equal(output.ptsSeconds, input.ptsSeconds);
    assert.equal(output.durationSeconds, input.durationSeconds);
    assert.equal(output.keyframe, input.keyframe);
    assert.notEqual(output.data, input.data);
  }
  assert.deepEqual(input.data, new Uint8Array([64, 64, 64, 7]));
});

it("checks CPU within a blacks frame", async () => {
  const budget = new MediaBudgetTracker();
  const reason = new Error("selectivecolor CPU budget");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 4) throw reason; };
  await assert.rejects(selectivecolor([frame()], "blacks=1", budget), error => error === reason);
  assert.equal(checks, 4);
});

it("yields for cancellation within a blacks frame", async () => {
  const budget = new MediaBudgetTracker();
  const controller = new AbortController();
  const reason = new Error("stop selectivecolor");
  let timer: ReturnType<typeof setImmediate> | undefined;
  budget.checkCpu = () => { timer ??= setImmediate(() => controller.abort(reason)); };
  try {
    await assert.rejects(selectivecolor([frame()], "blacks=1", budget, controller.signal), error => error === reason);
  } finally { clearImmediate(timer); }
});
