import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { dedot } from "./dedot.js";

function frame(width = 256, height = 256) {
  const pixels = new Uint8Array(width * height * 3).fill(128);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 5, colorspace: 0, fullRange: 0 } };
}

for (const mode of ["dotcrawl", "rainbows", "dotcrawl+rainbows"]) {
  it(`reserves retained planes and RGBA storage before filtering ${mode}`, async () => {
    const input = frame(8, 8);
    const bytes = input.native.pixels.length + input.data.length;
    await assert.rejects(dedot([input], `m=${mode}`, new MediaBudgetTracker({ maxMemoryBytes: bytes - 1 })),
      { limitName: "maxMemoryBytes" });
    const budget = new MediaBudgetTracker({ maxMemoryBytes: bytes });
    const [output] = await dedot([input], `m=${mode}`, budget);
    assert.equal(budget.getStats().peakMemoryBytes, bytes);
    assert.equal(output!.ptsSeconds, input.ptsSeconds);
    assert.equal(output!.durationSeconds, input.durationSeconds);
    assert.equal(output!.native!.rgba, output!.data);
    assert.notEqual(output!.native!.pixels, input.native.pixels);
    assert.ok(input.native.pixels.every(value => value === 128));
  });

  it(`checks CPU inside the ${mode} pixel loop`, async () => {
    const budget = new MediaBudgetTracker();
    const reason = new Error("dedot CPU budget");
    let checks = 0;
    budget.checkCpu = () => { if (++checks === 4) throw reason; };
    await assert.rejects(dedot([frame()], `m=${mode}`, budget), error => error === reason);
    assert.equal(checks, 4);
  });

  it(`yields for cancellation inside the ${mode} pixel loop`, async () => {
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const reason = new Error("stop dedot");
    let timer: ReturnType<typeof setImmediate> | undefined;
    budget.checkCpu = () => { timer ??= setImmediate(() => controller.abort(reason)); };
    try {
      await assert.rejects(dedot([frame()], `m=${mode}`, budget, controller.signal), error => error === reason);
    } finally { clearImmediate(timer); }
  });
}

it("rejects stale, unsupported, or mismatched native frames before allocation", async () => {
  const input = frame(8, 8);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 1 });
  input.native.rgba = new Uint8Array(input.data.length);
  await assert.rejects(dedot([input], "", budget), /retained 8-bit YUV444P/);
  input.native.rgba = input.data;
  input.native.format = 0;
  await assert.rejects(dedot([input], "", budget), /retained 8-bit YUV444P/);
  input.native.format = 5;
  await assert.rejects(dedot([input, frame(9, 8)], "", budget), /matching dimensions/);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

it("does not reserve output when all modes are disabled", async () => {
  const input = frame(8, 8);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 1 });
  const [output] = await dedot([input], "m=0", budget);
  assert.equal(output, input);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

it("honors cancellation before allocating output", async () => {
  const reason = new Error("cancel before dedot");
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 1 });
  await assert.rejects(dedot([frame(8, 8)], "", budget, AbortSignal.abort(reason)), error => error === reason);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

for (const option of ["m=4", "m=1.5", "tc=-1", "lt=2", "ct=unknown", "tl=", "unknown=1"]) {
  it(`rejects invalid option ${option}`, async () => {
    await assert.rejects(dedot([frame(8, 8)], option, new MediaBudgetTracker()), /dedot:/);
  });
}
