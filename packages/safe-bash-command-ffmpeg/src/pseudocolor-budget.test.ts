import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { pseudocolor } from "./pseudocolor.js";

function frame(width = 32, height = 32) {
  const pixels = new Uint8Array(width * height * 4).fill(100);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 79, colorspace: 5, fullRange: 0 } };
}

it("reserves lookup tables and retained frames and releases scratch", async () => {
  const source = frame(), bytes = source.data.length * 2;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 2048 + bytes * 2 });
  const output = await pseudocolor([source, source], "c0=255-val:opacity=0.5", budget);
  assert.equal(budget.getStats().peakMemoryBytes, 2048 + bytes * 2);
  assert.equal(budget.getStats().currentMemoryBytes, bytes * 2);
  for (const result of output) {
    assert.equal(result.ptsSeconds, source.ptsSeconds);
    assert.equal(result.durationSeconds, source.durationSeconds);
    assert.equal(result.native!.rgba, result.data);
    assert.equal(result.native!.colorspace, source.native.colorspace);
    assert.equal(result.native!.pixels[0], 127);
  }
  assert.notEqual(output[0]!.native!.pixels, output[1]!.native!.pixels);
  assert.deepEqual(source.native.pixels, new Uint8Array(source.native.pixels.length).fill(100));
});

for (const argument of ["", "preset=viridis:i=3", "p=blues", "p=highlights"]) {
  it(`rejects allocations before use and restores prior reservations on failure (${argument})`, async () => {
    const source = frame(), bytes = source.data.length * 2;
    for (const limit of [2047, 2048 + bytes - 1, 2048 + bytes * 2 - 1]) {
      const budget = new MediaBudgetTracker({ maxMemoryBytes: limit + 200 });
      budget.allocateMemory(200);
      await assert.rejects(pseudocolor([source, source], argument, budget), /maxMemoryBytes/);
      assert.equal(budget.getStats().currentMemoryBytes, 200);
    }
  });

  it(`checks sample work and yields for cancellation inside frames (${argument})`, async () => {
    for (const cancel of [false, true]) {
      const source = frame(128, 128), budget = new MediaBudgetTracker(), controller = new AbortController();
      const reason = new Error("stop pseudocolor samples");
      let checks = 0;
      budget.checkCpu = () => {
        if (++checks === 7) {
          if (cancel) setImmediate(() => controller.abort(reason));
          else throw reason;
        }
      };
      await assert.rejects(pseudocolor([source], argument, budget, controller.signal), error => error === reason);
      assert.equal(budget.getStats().currentMemoryBytes, 0);
      assert.deepEqual(source.native.pixels, new Uint8Array(source.native.pixels.length).fill(100));
    }
  });
}

it("rejects invalid options and unsupported or stale pixels", async () => {
  for (const option of ["i=-1", "i=4", "i=0.5", "opacity=-0.1", "opacity=1.1", "opacity=", "unknown=1", "c0=unknown", "preset=unknown", "p=", "p=constructor", "p=__proto__"]) {
    await assert.rejects(pseudocolor([frame()], option, new MediaBudgetTracker()), /pseudocolor:/);
  }
  const source = frame();
  for (const input of [{ ...source, data: source.data.slice() },
    { ...source, native: { ...source.native, format: 0 } },
    { ...source, native: { ...source.native, pixels: source.native.pixels.subarray(1) } }]) {
    await assert.rejects(pseudocolor([input], "", new MediaBudgetTracker()), /pseudocolor:/);
  }
});

it("presets override expressions and can be disabled or blended", async () => {
  const source = frame();
  const [mapped] = await pseudocolor([source], "p=viridis:i=3:c0=unknown", new MediaBudgetTracker());
  const [blended] = await pseudocolor([source], "p=viridis:i=3:opacity=0.5", new MediaBudgetTracker());
  assert.equal(mapped!.native!.pixels[source.width * source.height * 3], 255);
  for (let i = 0; i < source.native.pixels.length; i++) {
    assert.equal(blended!.native!.pixels[i], Math.trunc((source.native.pixels[i]! + mapped!.native!.pixels[i]!) / 2));
  }
  const [reset] = await pseudocolor([source], "p=viridis:p=none:c0=42", new MediaBudgetTracker());
  assert.equal(reset!.native!.pixels[0], 42);
});

for (const preset of ["highlights", "nominal", "preferred", "range1", "range2", "shadows", "total"]) {
  it(`preserves each original component and blends threshold fills (${preset})`, async () => {
    const source = frame(16, 16), size = 256;
    for (let i = 0; i < size; i++) {
      source.native.pixels[i] = i;
      source.native.pixels[size + i] = 255 - i;
      source.native.pixels[size * 2 + i] = (i * 17) % 256;
    }
    const [mapped] = await pseudocolor([source], `p=${preset}:c0=unknown`, new MediaBudgetTracker());
    const [blended] = await pseudocolor([source], `p=${preset}:opacity=0.5`, new MediaBudgetTracker());
    const [transparent] = await pseudocolor([source], `p=${preset}:opacity=0`, new MediaBudgetTracker());
    assert.deepEqual(transparent!.native!.pixels, source.native.pixels);
    for (let i = 0; i < source.native.pixels.length; i++) {
      assert.equal(blended!.native!.pixels[i], Math.trunc((source.native.pixels[i]! + mapped!.native!.pixels[i]!) / 2));
    }
    // Luma 100 belongs to the preserved interval of every threshold preset.
    for (let plane = 0; plane < 3; plane++) {
      assert.equal(mapped!.native!.pixels[plane * size + 100], source.native.pixels[plane * size + 100]);
    }
    const [reset] = await pseudocolor([source], `p=${preset}:p=none:c0=42`, new MediaBudgetTracker());
    assert.equal(reset!.native!.pixels[0], 42);
  });
}
