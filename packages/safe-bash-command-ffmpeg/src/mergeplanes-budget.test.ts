import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { mergePlanes, parseMergePlanesMapping } from "./mergeplanes.js";

const filter = parseMergePlanesMapping("format=yuv444p:map0p=2:map1p=0:map2p=1");
function frame(width = 16, height = 16) {
  const data = new Uint8Array(width * height * 4);
  const pixels = Uint8Array.from({ length: width * height * 3 }, (_, i) => i % 251);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { width, height, rgba: data, pixels, format: 5, colorspace: 5, fullRange: 0 } };
}

it("bounds all retained output storage and releases it on rejection", async () => {
  const input = frame();
  const bytes = input.data.length + input.native.pixels.length;
  for (const maxMemoryBytes of [bytes - 1, 3 * bytes + 127]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    await assert.rejects(mergePlanes([[input, input]], filter, budget), { limitName: "maxMemoryBytes" });
    budget.allocateMemory(maxMemoryBytes);
  }
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 3 * bytes + 128 });
  const output = await mergePlanes([[input, input]], filter, budget);
  assert.equal(budget.getStats().peakMemoryBytes, 3 * bytes + 128);
  for (const result of output) {
    assert.equal(result.ptsSeconds, input.ptsSeconds);
    assert.equal(result.durationSeconds, input.durationSeconds);
    assert.equal(result.native!.rgba, result.data);
    assert.notEqual(result.native!.pixels, input.native.pixels);
  }
  assert.deepEqual(input.native.pixels, frame().native.pixels);
});

it("checks CPU inside sample copying and releases rejected storage", async () => {
  const input = frame(256, 256);
  const bytes = input.data.length + input.native.pixels.length;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: bytes });
  let checks = 0;
  const reason = new Error("sample work limit");
  budget.checkCpu = () => { if (++checks === 5) throw reason; };
  await assert.rejects(mergePlanes([[input]], filter, budget), error => error === reason);
  assert.equal(checks, 5);
  budget.allocateMemory(bytes);
});

it("cooperatively cancels sample copying with the original reason", async () => {
  const controller = new AbortController();
  const reason = new Error("stop plane routing");
  const budget = new MediaBudgetTracker();
  let checks = 0;
  let timer: ReturnType<typeof setImmediate> | undefined;
  budget.checkCpu = () => { if (++checks === 3) timer = setImmediate(() => controller.abort(reason)); };
  try {
    await assert.rejects(mergePlanes([[frame(256, 256)]], filter, budget, controller.signal), error => error === reason);
  } finally { clearImmediate(timer); }
});

it("rejects stale or incompatible native planes", async () => {
  for (const change of [
    { rgba: new Uint8Array(1024) }, { format: 0 }, { width: 8 }, { pixels: new Uint8Array(767) }
  ]) {
    const input = frame();
    Object.assign(input.native, change);
    await assert.rejects(mergePlanes([[input]], filter, new MediaBudgetTracker()), /retained 8-bit YUV444P/);
  }
});

const multi = parseMergePlanesMapping("format=yuv444p:map0s=1:map0p=1:map1s=0:map1p=2:map2s=1:map2p=0");

it("reserves converter scratch before converting a multi-input frame", async () => {
  const input = frame();
  const bytes = input.data.length + input.native.pixels.length;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 2 * bytes + 127 });
  await assert.rejects(mergePlanes([[input], [frame()]], multi, budget), { limitName: "maxMemoryBytes" });
  budget.allocateMemory(2 * bytes + 127);
});

it("rejects incompatible streams and releases retained output on a later frame", async () => {
  for (const change of [{ width: 8 }, { ptsSeconds: 2 }, { durationSeconds: 0.5 },
    { native: { ...frame().native, format: 0 } }]) {
    const input = frame();
    const other = { ...frame(), ...change };
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 8192 });
    await assert.rejects(mergePlanes([[input, input], [frame(), other]], multi, budget), /mergeplanes:/);
    budget.allocateMemory(8192);
  }
});

it("requires all selected streams and matching frame counts", async () => {
  await assert.rejects(mergePlanes([[frame()]], multi, new MediaBudgetTracker()), /video inputs/);
  await assert.rejects(mergePlanes([[frame()], []], multi, new MediaBudgetTracker()), /matching frame counts/);
});

it("cancels multi-input sample copying and releases output memory", async () => {
  const input = frame(256, 256);
  const controller = new AbortController();
  const reason = new Error("stop multi-input plane copy");
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 1000000 });
  let checks = 0;
  let timer: ReturnType<typeof setImmediate> | undefined;
  budget.checkCpu = () => { if (++checks === 3) timer = setImmediate(() => controller.abort(reason)); };
  try {
    await assert.rejects(mergePlanes([[input], [input]], multi, budget, controller.signal), error => error === reason);
    budget.allocateMemory(1000000);
  } finally { clearImmediate(timer); }
});
