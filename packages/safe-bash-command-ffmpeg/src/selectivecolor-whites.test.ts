import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { selectivecolor } from "./selectivecolor.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./fixtures/selectivecolor-whites.json" with { type: "json" };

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

function frame(width = 256, height = 256) {
  return { width, height, data: new Uint8Array(width * height * 4).fill(200),
    ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true };
}

it("requires every component above 128 and rounds halfway corrections to even", async () => {
  const input = { ...frame(5, 1), data: new Uint8Array([
    128, 255, 255, 1, 255, 128, 255, 2, 255, 255, 128, 3,
    129, 129, 129, 4, 130, 130, 130, 5
  ]) };
  const [output] = await selectivecolor([input], "whites=0.5 0.5 0.5", new MediaBudgetTracker());
  assert.deepEqual(output!.data, new Uint8Array([
    128, 255, 255, 1, 255, 128, 255, 2, 255, 255, 128, 3,
    127, 127, 127, 4, 128, 128, 128, 5
  ]));
});

it("charges retained whites output before allocating and preserves source and timing", async t => {
  const input = frame(8, 8);
  const bytes = input.data.byteLength + 9 * 4 * Float32Array.BYTES_PER_ELEMENT;
  const arrays = t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {}));
  await assert.rejects(selectivecolor([input], "whites=1", new MediaBudgetTracker({ maxMemoryBytes: bytes - 1 })),
    { limitName: "maxMemoryBytes" });
  assert.equal(arrays.mock.callCount(), 0);
  arrays.mock.restore();
  const budget = new MediaBudgetTracker({ maxMemoryBytes: bytes });
  const [output] = await selectivecolor([input], "whites=1", budget);
  assert.equal(budget.getStats().peakMemoryBytes, bytes);
  assert.equal(output!.ptsSeconds, input.ptsSeconds);
  assert.equal(output!.durationSeconds, input.durationSeconds);
  assert.notEqual(output!.data, input.data);
  assert.ok(input.data.every(value => value === 200));
});

it("checks CPU within a whites frame", async () => {
  const budget = new MediaBudgetTracker();
  const reason = new Error("selectivecolor CPU budget");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 4) throw reason; };
  await assert.rejects(selectivecolor([frame()], "whites=1", budget), error => error === reason);
  assert.equal(checks, 4);
});

it("yields for cancellation within a whites frame", async () => {
  const budget = new MediaBudgetTracker();
  const controller = new AbortController();
  const reason = new Error("stop selectivecolor");
  let timer: ReturnType<typeof setImmediate> | undefined;
  budget.checkCpu = () => { timer ??= setImmediate(() => controller.abort(reason)); };
  try {
    await assert.rejects(selectivecolor([frame()], "whites=1", budget, controller.signal), error => error === reason);
  } finally { clearImmediate(timer); }
});
