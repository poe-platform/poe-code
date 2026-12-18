import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, image2Ast } from "@poe-code/mp4-ast";
import { encodeImage, decodeImage } from "@poe-code/image-ast/portable";
import { Volume } from "memfs";
import { scaleFrame } from "./scale.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const pixels = new Uint8Array([10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255, 100, 110, 120, 255]);
const expected = Uint8Array.from([
  ...pixels.slice(0, 4), ...pixels.slice(0, 4), ...pixels.slice(4, 8), ...pixels.slice(4, 8),
  ...pixels.slice(0, 4), ...pixels.slice(0, 4), ...pixels.slice(4, 8), ...pixels.slice(4, 8),
  ...pixels.slice(8, 12), ...pixels.slice(8, 12), ...pixels.slice(12), ...pixels.slice(12),
  ...pixels.slice(8, 12), ...pixels.slice(8, 12), ...pixels.slice(12), ...pixels.slice(12)
]);

for (const remaining of [0, 64]) {
  it(`rejects scale before output or weight allocation with ${remaining} bytes remaining`, async t => {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 16 + remaining });
    budget.allocateMemory(16);
    const arrays = t.mock.method(Array, "from");
    const outputs = t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {}));
    await assert.rejects(scaleFrame(pixels, 2, 2, 4, 4, budget, undefined, "bilinear"), /maxMemoryBytes/);
    assert.equal(arrays.mock.callCount(), 0);
    assert.equal(outputs.mock.callCount(), 0);
    assert.equal(budget.getStats().currentMemoryBytes, 16);
  });
}

it("releases interpolation tables while retaining the live scaled output", async t => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 1168 });
  budget.allocateMemory(16);
  const reservations = t.mock.method(budget, "allocateMemory");
  const output = await scaleFrame(pixels, 2, 2, 4, 4, budget, undefined, "bilinear");
  assert.deepEqual(output, expected);
  assert.ok(reservations.mock.calls[0]!.arguments[0]! > 64, "include interpolation storage");
  assert.equal(budget.getStats().currentMemoryBytes, 80);
  budget.releaseMemory(output.byteLength);
  assert.equal(budget.getStats().currentMemoryBytes, 16);
});

for (const failure of ["allocation", "cancel", "cpu"] as const) {
  it(`releases scale reservations after ${failure}`, async t => {
    const limits = { maxCpuMs: Infinity };
    const budget = new MediaBudgetTracker(limits);
    budget.allocateMemory(16);
    const controller = new AbortController();
    t.mock.method(Array, "from", new Proxy(Array.from, {
      apply(target, receiver, args) {
        if (failure === "allocation") throw new Error("allocation failed");
        if (failure === "cancel") controller.abort(new Error("scale cancelled"));
        if (failure === "cpu") limits.maxCpuMs = -1;
        return Reflect.apply(target, receiver, args);
      }
    }));
    await assert.rejects(scaleFrame(pixels, 2, 2, 4, 4, budget, controller.signal, "bilinear"),
      failure === "allocation" ? /allocation failed/ : failure === "cancel" ? /scale cancelled/ : /maxCpuMs/);
    assert.equal(budget.getStats().currentMemoryBytes, 16);
  });
}

it("releases tables and output reservations if output allocation fails", async t => {
  const budget = new MediaBudgetTracker();
  budget.allocateMemory(16);
  t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
    construct() { throw new Error("output allocation failed"); }
  }));
  await assert.rejects(scaleFrame(pixels, 2, 2, 4, 4, budget, undefined, "bilinear"), /output allocation failed/);
  assert.equal(budget.getStats().currentMemoryBytes, 16);
});

it("releases tables and output when cancelled during interpolation", async t => {
  const budget = new MediaBudgetTracker();
  budget.allocateMemory(16);
  const controller = new AbortController();
  t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
    construct(target, args) {
      queueMicrotask(() => controller.abort(new Error("cancel interpolation")));
      return Reflect.construct(target, args);
    }
  }));
  await assert.rejects(scaleFrame(pixels, 2, 2, 32, 32, budget, controller.signal, "bilinear"), /cancel interpolation/);
  assert.equal(budget.getStats().currentMemoryBytes, 16);
});

it("does not charge storage when scaling returns the input unchanged", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 16 });
  budget.allocateMemory(16);
  assert.equal(await scaleFrame(pixels, 2, 2, 2, 2, budget), pixels);
  assert.equal(budget.getStats().currentMemoryBytes, 16);
});

for (const remaining of [0, 64, Infinity]) {
  it(`checks scale memory after admitted input in the full command (${remaining} remaining)`, async t => {
    const image = image2Ast();
    const png = encodeImage({ width: 2, height: 2, data: pixels, channels: 4,
      format: "png", space: "srgb", depth: "uchar", density: 72, hasAlpha: true
    }, { format: "png" }).data;
    const limits = { maxMemoryBytes: Infinity };
    let admitted = false;
    let scaledFrames = 0;
    const ast = { ...image, parse(bytes: Uint8Array, options?: Parameters<typeof image.parse>[1]) {
      const doc = image.parse(bytes, options);
      const budget = options!.budget!;
      budget.allocateMemory(pixels.byteLength);
      budget.recordFrame(2, 2);
      limits.maxMemoryBytes = budget.getStats().currentMemoryBytes + remaining;
      admitted = true;
      const recordFrame = budget.recordFrame.bind(budget);
      t.mock.method(budget, "recordFrame", (width: number, height: number) => {
        if (width === 4 && height === 4) scaledFrames++;
        recordFrame(width, height);
      });
      return { ...doc, tracks: doc.tracks.map(track => ({ ...track, decodedVideoFrames: [{
        width: 2, height: 2, data: pixels, ptsSeconds: 0, durationSeconds: 1, keyframe: true
      }] })) };
    } };
    const volume = Volume.fromJSON({});
    volume.writeFileSync("/in.png", png);
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ asts: [ast], limits }), {
      command: "ffmpeg", args: ["-i", "/in.png", "-vf", "scale=4:4:flags=bilinear", "-frames:v", "1", "/out.png"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(admitted, true);
    assert.equal(scaledFrames, 1, "input decoding must not mask scale admission");
    if (remaining === Infinity) {
      assert.equal(result.exitCode, 0, stderr);
      const output = decodeImage(volume.readFileSync("/out.png") as Buffer);
      assert.equal(output.width, 4);
      assert.equal(output.height, 4);
      assert.deepEqual(output.data, expected);
    } else {
      assert.notEqual(result.exitCode, 0, stderr);
      assert.match(stderr, /maxMemoryBytes/);
      assert.equal(volume.existsSync("/out.png"), false);
    }
  });
}
