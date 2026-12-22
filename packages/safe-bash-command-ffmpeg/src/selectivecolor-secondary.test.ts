import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import { selectivecolor } from "./selectivecolor.js";
import reference from "./fixtures/selectivecolor-secondary.json" with { type: "json" };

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
  return { width, height, data: new Uint8Array(width * height * 4).fill(128),
    ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true };
}

it("charges retained output before allocating and preserves timing and source bytes", async t => {
  const input = frame(8, 8);
  const bytes = input.data.byteLength + 9 * 4 * Float32Array.BYTES_PER_ELEMENT;
  const arrays = t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {}));
  await assert.rejects(selectivecolor([input], "cyans=1", new MediaBudgetTracker({ maxMemoryBytes: bytes - 1 })),
    { limitName: "maxMemoryBytes" });
  assert.equal(arrays.mock.callCount(), 0);
  arrays.mock.restore();
  const budget = new MediaBudgetTracker({ maxMemoryBytes: bytes });
  const [output] = await selectivecolor([input], "cyans=1", budget);
  assert.equal(budget.getStats().peakMemoryBytes, bytes);
  assert.equal(output!.ptsSeconds, input.ptsSeconds);
  assert.equal(output!.durationSeconds, input.durationSeconds);
  assert.deepEqual(output!.data, input.data);
  assert.notEqual(output!.data, input.data);
  assert.ok(input.data.every(value => value === 128));
});

it("checks CPU within a secondary-color frame", async () => {
  const budget = new MediaBudgetTracker();
  const reason = new Error("selectivecolor CPU budget");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 4) throw reason; };
  await assert.rejects(selectivecolor([frame()], "magentas=1", budget), error => error === reason);
  assert.equal(checks, 4);
});

it("yields for cancellation within a secondary-color frame", async () => {
  const budget = new MediaBudgetTracker();
  const controller = new AbortController();
  const reason = new Error("stop selectivecolor");
  let timer: ReturnType<typeof setImmediate> | undefined;
  budget.checkCpu = () => { timer ??= setImmediate(() => controller.abort(reason)); };
  try {
    await assert.rejects(selectivecolor([frame()], "yellows=1", budget, controller.signal), error => error === reason);
  } finally { clearImmediate(timer); }
});

it("sums independently clipped primary and secondary corrections from the original pixel", async () => {
  const input = { ...frame(1, 1), data: new Uint8Array([30, 100, 200, 7]) };
  const [output] = await selectivecolor([input], "blues=-1:cyans=1", new MediaBudgetTracker());
  // Red receives round((1 - 30/255) * 100) + round((-30/255) * 70) = 88 - 8.
  assert.deepEqual(output!.data, new Uint8Array([110, 100, 200, 7]));
  assert.deepEqual(input.data, new Uint8Array([30, 100, 200, 7]));
});

for (const option of ["cyans=1.01", "magentas=-1.01", "yellows=NaN", "cyans=0 0 0 2"]) {
  it(`rejects ${option} without replacing output`, async () => {
    const result = await render(reference.inputs["rgb24 8x8"], `selectivecolor=${option}`);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /selectivecolor/);
    assert.equal(result.output.toString(), "existing output");
  });
}
