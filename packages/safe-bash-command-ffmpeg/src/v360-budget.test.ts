import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { v360 } from "./v360.js";

const geometry = "input=equirect:output=equirect:interp=nearest";
function frame(width = 256, height = 128) {
  return { width, height, data: new Uint8Array(width * height * 4).fill(127),
    ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true };
}

it("reserves exactly the output raster and preserves timing without mutating the input", async () => {
  const input = frame(16, 8);
  const bytes = input.data.length;
  const limited = new MediaBudgetTracker({ maxMemoryBytes: bytes - 1 });
  await assert.rejects(v360([input], `${geometry}:yaw=90`, "gbrp", limited), { limitName: "maxMemoryBytes" });
  const budget = new MediaBudgetTracker({ maxMemoryBytes: bytes });
  const [output] = await v360([input], `${geometry}:yaw=90`, "gbrp", budget);
  assert.equal(budget.getStats().peakMemoryBytes, bytes);
  assert.equal(output!.ptsSeconds, input.ptsSeconds);
  assert.equal(output!.durationSeconds, input.durationSeconds);
  assert.equal(output!.keyframe, input.keyframe);
  assert.notEqual(output!.data, input.data);
  assert.ok(input.data.every(value => value === 127));
});

it("enforces memory limits across retained output frames", async () => {
  const input = frame(16, 8);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: input.data.length });
  await assert.rejects(v360([input, input], `${geometry}:h_flip=1`, "gbrp", budget), { limitName: "maxMemoryBytes" });
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("checks CPU within a frame and releases output on failure", async () => {
  const budget = new MediaBudgetTracker();
  const reason = new Error("v360 CPU budget");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 3) throw reason; };
  await assert.rejects(v360([frame()], `${geometry}:yaw=90`, "gbrp", budget), error => error === reason);
  assert.equal(checks, 3);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("yields for cancellation inside a frame and releases output", async () => {
  const budget = new MediaBudgetTracker();
  const controller = new AbortController();
  const reason = new Error("stop v360");
  let timer: ReturnType<typeof setImmediate> | undefined;
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 2) timer = setImmediate(() => controller.abort(reason)); };
  try {
    await assert.rejects(v360([frame()], `${geometry}:pitch=180`, "gbrp", budget, controller.signal), error => error === reason);
    assert.ok(budget.getStats().peakMemoryBytes > 0);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  } finally { clearImmediate(timer); }
});

it("honors cancellation before reserving output", async () => {
  const budget = new MediaBudgetTracker();
  const reason = new Error("cancel before v360");
  await assert.rejects(v360([frame()], `${geometry}:yaw=90`, "gbrp", budget, AbortSignal.abort(reason)), error => error === reason);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

it("returns identity frames without reserving output", async () => {
  const input = frame(16, 8);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 1 });
  const [output] = await v360([input], geometry, "gbrp", budget);
  assert.equal(output, input);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

for (const argument of [
  "yaw=45", "pitch=90", "roll=90", "h_flip=2", "yaw=", "yaw=NaN", "h_flip=1:yaw=90",
  "input=cube", "output=cube", "interp=linear", "in_stereo=sbs", "out_stereo=tb", "h_fov=180",
  "in_trans=1", "rot_order=ypr", "unknown=1"
]) {
  it(`rejects unqualified geometry ${argument} before allocating`, async () => {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 1 });
    await assert.rejects(v360([frame(16, 8)], `${geometry}:${argument}`, "gbrp", budget), /v360:/);
    assert.equal(budget.getStats().peakMemoryBytes, 0);
  });
}

it("rejects other input formats and nonintegral pixel turns", async () => {
  await assert.rejects(v360([frame(16, 8)], geometry, "yuv444p", new MediaBudgetTracker()), /GBRP/);
  await assert.rejects(v360([frame(15, 8)], `${geometry}:yaw=90`, "gbrp", new MediaBudgetTracker()), /integral pixel turn/);
});
