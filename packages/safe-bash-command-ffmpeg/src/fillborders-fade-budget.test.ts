import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFillbordersFade } from "./fillborders-fade.js";

function frame(width = 8, height = 8) {
  const data = new Uint8Array(width * height * 4).fill(100);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true };
}
const argument = "left=2:right=2:top=2:bottom=2:mode=fade:color=0x22446680";

it("reserves each retained output before allocating and preserves earlier reservations on failure", async () => {
  const input = frame(), bytes = input.data.byteLength;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 200 + bytes * 2 - 1 });
  budget.allocateMemory(200);
  const filter = createFillbordersFade(argument, "gbrap", budget);
  const output = await filter(input);
  assert.equal(budget.getStats().currentMemoryBytes, 200 + bytes);
  assert.equal(budget.getStats().peakMemoryBytes, 200 + bytes);
  await assert.rejects(filter(input), { limitName: "maxMemoryBytes" });
  assert.equal(budget.getStats().currentMemoryBytes, 200 + bytes);
  assert.equal(output.ptsSeconds, input.ptsSeconds);
  assert.equal(output.durationSeconds, input.durationSeconds);
  assert.notEqual(output.data, input.data);
  assert.ok(input.data.every(value => value === 100));
});

it("checks frame and pixel limits before allocating", async () => {
  for (const limits of [{ maxFrames: 0 }, { maxPixelsPerFrame: 63 }]) {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(createFillbordersFade(argument, "gbrap", budget)(frame()), { limitName: Object.keys(limits)[0] });
    assert.equal(budget.getStats().peakMemoryBytes, 0);
  }
});

for (const cancel of [false, true]) {
  it(`interrupts pixel work and releases failed output (${cancel ? "cancellation" : "CPU limit"})`, async () => {
    const input = frame(128, 128), budget = new MediaBudgetTracker(), controller = new AbortController();
    const reason = new Error("stop fillborders fade");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 4) {
        if (cancel) setImmediate(() => controller.abort(reason));
        else throw reason;
      }
    };
    budget.allocateMemory(200);
    await assert.rejects(createFillbordersFade(argument, "gbrap", budget, controller.signal)(input), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 200);
    assert.ok(input.data.every(value => value === 100));
  });
}

it("rejects invalid options and dimensions before allocating", async () => {
  for (const option of ["", "mode=smear", "mode=6", "left=-1:mode=fade", "right=NaN:mode=fade", "top=Infinity:mode=fade",
    "bottom=2147483648:mode=fade", "unknown=1:mode=fade", "color=invalid:mode=fade"]) {
    assert.throws(() => createFillbordersFade(option, "gbrap", new MediaBudgetTracker()));
  }
  assert.throws(() => createFillbordersFade(argument, "yuv444p", new MediaBudgetTracker()), /gbrp/);
  for (const option of ["left=8", "right=8", "top=8", "bottom=8", "left=5", "right=5", "top=5", "bottom=5", "left=5:right=4", "top=5:bottom=4"]) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(createFillbordersFade(`${option}:mode=fade`, "gbrap", budget)(frame()), /borders/);
    assert.equal(budget.getStats().peakMemoryBytes, 0);
  }
});

it("accepts positional options and numeric fade mode and preserves the unchanged interior", async () => {
  const input = frame();
  const named = await createFillbordersFade(argument, "gbrap", new MediaBudgetTracker())(input);
  const positional = await createFillbordersFade("2:2:2:2:5:0x22446680", "gbrap", new MediaBudgetTracker())(input);
  assert.deepEqual(positional, named);
  assert.deepEqual([...named.data.subarray((3 * 8 + 3) * 4, (3 * 8 + 4) * 4)], [100, 100, 100, 100]);
  const gbr = await createFillbordersFade(argument, "gbrp", new MediaBudgetTracker())(input);
  assert.equal(gbr.data[3], 255);
});

it("truncates fixed-point terms and both corner stages for three-pixel borders", async () => {
  const output = await createFillbordersFade("left=3:right=3:top=3:bottom=3:mode=fade:color=0x22222222", "gbrap", new MediaBudgetTracker())(frame());
  const red = (x: number, y: number) => output.data[(y * 8 + x) * 4];
  assert.equal(red(2, 4), 77);
  assert.equal(red(4, 2), 77);
  assert.equal(red(2, 2), 62);
  assert.equal(red(5, 5), 100);
  assert.equal(red(6, 5), 77);
  assert.equal(red(6, 6), 62);
});

it("keeps zero-width borders unchanged and rejects pre-cancelled work before allocation", async () => {
  const input = frame(), budget = new MediaBudgetTracker();
  const unchanged = await createFillbordersFade("mode=fade", "gbrap", budget)(input);
  assert.deepEqual(unchanged.data, input.data);
  const controller = new AbortController(), reason = new Error("cancel before fade");
  controller.abort(reason);
  await assert.rejects(createFillbordersFade(argument, "gbrap", budget, controller.signal)(input), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, input.data.byteLength);
});
