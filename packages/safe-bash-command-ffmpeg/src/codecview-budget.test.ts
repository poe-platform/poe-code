import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, yuv420pToRgba } from "@poe-code/mp4-ast";
import { codecview, qp } from "./codecview.js";

function frame(width = 48, height = 32) {
  const size = width * height, chroma = Math.ceil(width / 2) * Math.ceil(height / 2);
  const pixels = new Uint8Array(size + chroma * 2).fill(100);
  const data = yuv420pToRgba(pixels.subarray(0, size), pixels.subarray(size, size + chroma), pixels.subarray(size + chroma), width, height);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 0, colorspace: 5, fullRange: 0 },
    quantizers: new Int8Array(Math.ceil(width / 16) * Math.ceil(height / 16)).fill(12) };
}

async function collect(frames: ReturnType<typeof codecview>) {
  const output = [];
  for await (const item of frames) output.push(item);
  return output;
}

it("preserves source pixels, timestamps and QP side data while painting both chroma planes", async () => {
  const input = frame();
  input.quantizers.set([8, 12, 24, 24, 12, 8]);
  const budget = new MediaBudgetTracker();
  const [output] = await collect(codecview([input], "qp=1", budget));
  assert.ok(output);
  const size = input.width * input.height, chroma = size / 4;
  assert.deepEqual(output.native!.pixels.subarray(0, size), input.native.pixels.subarray(0, size));
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 24; x++) {
      const expected = [[16, 24, 49], [49, 24, 16]][y >> 3]![x >> 3];
      assert.equal(output.native!.pixels[size + y * 24 + x], expected);
      assert.equal(output.native!.pixels[size + chroma + y * 24 + x], expected);
    }
  }
  assert.ok(input.native.pixels.every(value => value === 100));
  assert.equal(output.quantizers, input.quantizers);
  assert.equal(output.ptsSeconds, input.ptsSeconds);
  assert.equal(output.durationSeconds, input.durationSeconds);
  assert.equal(budget.getStats().currentMemoryBytes, input.native.pixels.length + input.data.length);
  assert.deepEqual(output.data, yuv420pToRgba(output.native!.pixels.subarray(0, size),
    output.native!.pixels.subarray(size, size + chroma), output.native!.pixels.subarray(size + chroma), input.width, input.height));
});

it("passes absent or disabled QP data through without allocating pixel storage", async () => {
  const input = frame();
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 1 });
  assert.equal((await collect(codecview([input], "qp=0", budget)))[0], input);
  const { quantizers: ignoredQuantizers, ...absent } = input;
  assert.equal((await collect(codecview([absent], "qp=1", budget)))[0], absent);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

it("reserves overlay buffers before allocation without releasing caller reservations", async () => {
  const input = frame();
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 100 + input.native.pixels.length + input.data.length });
  budget.allocateMemory(100);
  await assert.rejects(collect(codecview([input], "qp=1", budget)), { limitName: "maxMemoryBytes" });
  assert.equal(budget.getStats().currentMemoryBytes, 100);
});

for (const filter of ["qp", "codecview"] as const) {
  it(`${filter} releases working storage on CPU exhaustion`, async () => {
    const budget = new MediaBudgetTracker();
    const reason = new Error("exhausted work");
    let checks = 0;
    budget.checkCpu = () => { if (++checks === 3) throw reason; };
    const input = frame(1024, 1024);
    await assert.rejects(collect(filter === "qp" ? qp([input], "8+4*x", budget)
      : codecview([input], "qp=1", budget)), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  });

  it(`${filter} yields to cancellation within a frame`, async () => {
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const reason = new Error("cancel filter");
    budget.checkCpu = () => { setTimeout(() => controller.abort(reason), 0); };
    const input = frame(1024, 1024);
    await assert.rejects(collect(filter === "qp" ? qp([input], "8+4*x", budget, controller.signal)
      : codecview([input], "qp=1", budget, controller.signal)), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  });
}

it("releases QP expression scratch when a consumer stops early", async () => {
  const input = frame();
  const budget = new MediaBudgetTracker();
  const stream = qp([input, input], "24", budget);
  const output = await stream.next();
  assert.equal(output.value!.data, input.data);
  assert.equal(output.value!.native, input.native);
  await stream.return(undefined);
  assert.equal(budget.getStats().currentMemoryBytes, input.quantizers.length);
});

it("handles partial macroblocks and odd chroma dimensions", async () => {
  const input = frame(17, 19);
  input.quantizers.set([8, 12, 24, 12]);
  const [output] = await collect(codecview([input], "qp=1", new MediaBudgetTracker()));
  assert.ok(output);
  const size = 17 * 19;
  for (const offset of [size, size + 9 * 10]) {
    assert.equal(output.native!.pixels[offset], 16);
    assert.equal(output.native!.pixels[offset + 8], 24);
    assert.equal(output.native!.pixels[offset + 8 * 9], 49);
    assert.equal(output.native!.pixels[offset + 9 * 10 - 1], 24);
  }
});

for (const maxMemoryBytes of [1, 257]) {
  it(`releases failed QP reservations at ${maxMemoryBytes} bytes`, async () => {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: maxMemoryBytes + 100 });
    budget.allocateMemory(100);
    await assert.rejects(collect(qp([frame()], "12", budget)), { limitName: "maxMemoryBytes" });
    assert.equal(budget.getStats().currentMemoryBytes, 100);
  });
}
