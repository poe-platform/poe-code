import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { scaleFrame } from "./scale.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import references from "./fixtures/scale-bicubic-parameters.json" with { type: "json" };

async function scale(input: Buffer, format: string, size: string, filter: string) {
  const volume = Volume.fromJSON({ "/in": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
      "-video_size", size, "-i", "/in", "-vf", filter, "-pix_fmt", format, "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, volume };
}

for (const filter of ["scale=param0=0.5", "scale=param1=0.25",
  "scale=w=8:h=6:flags=bicubic:param0=0.5:param1=0.25"]) {
  it(`${filter} preserves unchanged-size YUV bytes`, async () => {
    const input = Buffer.from(Array.from({ length: 72 }, (_, i) => 16 + (37 * i) % 216));
    const { result, stderr, volume } = await scale(input, "yuv420p", "8x6", filter);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(volume.readFileSync("/out"), input);
  });
}

// Recorded FFmpeg n7 and upstream Wasm fractional gray controls.
// swscale's fixed-point rounding differs by at most one level.
for (const { filter, expectedHex } of references.cases) {
  it(`${filter} selects the requested bicubic kernel`, async () => {
    const { result, stderr, volume } = await scale(Buffer.from(references.inputHex, "hex"), "gray", "8x8", filter);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    const expected = Buffer.from(expectedHex, "hex");
    assert.equal(output.length, expected.length);
    for (const [i, sample] of expected.entries()) {
      assert.ok(Math.abs(output[i]! - sample) <= 1, `sample ${i}: ${output[i]} vs ${sample}`);
    }
  });
}

for (const parameter of ["param0", "param1"]) {
  for (const value of ["NaN", "Infinity", "garbage", ""]) {
    it(`rejects invalid ${parameter}=${value} before writing output`, async () => {
      const { result, stderr, volume } = await scale(Buffer.alloc(64), "gray", "8x8", `scale=${parameter}=${value}`);
      assert.notEqual(result.exitCode, 0);
      assert.ok(stderr.includes(`scale: invalid ${parameter}`), stderr);
      assert.equal(volume.existsSync("/out"), false);
    });
  }
}

it("admits parameterized scaling memory before allocating output or weights", async t => {
  const input = new Uint8Array(8 * 8 * 4);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 0 });
  const arrays = t.mock.method(Array, "from");
  const outputs = t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {}));
  await assert.rejects(scaleFrame(input, 8, 8, 12, 10, budget, undefined, "bicubic", 0.5, 0.25), /maxMemoryBytes/);
  assert.equal(arrays.mock.callCount(), 0);
  assert.equal(outputs.mock.callCount(), 0);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("cancels parameterized interpolation and releases its memory", async t => {
  const input = new Uint8Array(8 * 8 * 4);
  const budget = new MediaBudgetTracker();
  const controller = new AbortController();
  const reason = new Error("cancel bicubic interpolation");
  t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
    construct(target, args) {
      queueMicrotask(() => controller.abort(reason));
      return Reflect.construct(target, args);
    }
  }));
  await assert.rejects(scaleFrame(input, 8, 8, 32, 32, budget, controller.signal, "bicubic", 0.5, 0.25), reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
