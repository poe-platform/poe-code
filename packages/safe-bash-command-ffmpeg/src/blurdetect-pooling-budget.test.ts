import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { blurdetect } from "./blurdetect.js";
import reference from "./fixtures/blurdetect-pooling.json" with { type: "json" };

const quiet = { logLevel: 0, async write() {} };
const settings = "high=0.5:low=0.05:radius=8:block_width=1:block_height=1:block_pct=25";

function frame() {
  const source = Buffer.from(reference.inputBase64, "base64");
  const data = new Uint8Array(128 * 128 * 4);
  const pixels = new Uint8Array(128 * 128 * 3);
  for (let plane = 0; plane < 3; plane++) for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) {
    pixels[plane * 128 * 128 + y * 128 + x] = source[y % 32 * 32 + x % 32]!;
  }
  return { width: 128, height: 128, data, ptsSeconds: 0, durationSeconds: 1 / 4, keyframe: true,
    native: { pixels, rgba: data, width: 128, height: 128, format: 5, colorspace: 0, fullRange: 0 } };
}

async function collect(argument: string, budget: MediaBudgetTracker, signal?: AbortSignal) {
  const output = [];
  for await (const value of blurdetect([frame()], argument, "yuv444p", budget, quiet, signal)) output.push(value);
  return output;
}

it("charges block storage before allocation and reuses scratch across selected planes", async () => {
  const scratch = 128 * 128 * (5 + 4);
  for (const planes of [1, 7]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: scratch + 192 });
    await collect(`${settings}:planes=${planes}`, budget);
    assert.equal(budget.getStats().peakMemoryBytes, scratch + 192);
    assert.equal(budget.getStats().currentMemoryBytes, 192);
  }
  const budget = new MediaBudgetTracker({ maxMemoryBytes: scratch - 1 });
  await assert.rejects(collect(settings, budget), { limitName: "maxMemoryBytes" });
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("accounts for each selected plane and skips unselected plane work", async () => {
  let singleChecks = 0;
  const single = new MediaBudgetTracker();
  single.checkCpu = () => { singleChecks++; };
  const expected = await collect(`${settings}:planes=1`, single);
  for (const planes of [2, 4, 7, 0]) {
    let checks = 0;
    const budget = new MediaBudgetTracker();
    budget.checkCpu = () => { checks++; };
    const output = await collect(`${settings}:planes=${planes}`, budget);
    assert.equal(output[0]!.filterMetadata!["lavfi.blur"], planes ? expected[0]!.filterMetadata!["lavfi.blur"] : "0.000000");
    if (planes === 7) assert.ok(checks > 2 * singleChecks);
    else if (planes) assert.equal(checks, singleChecks);
    else assert.equal(checks, 1);
  }
  const budget = new MediaBudgetTracker();
  const reason = new Error("selected plane work exhausted");
  let checks = 0;
  budget.checkCpu = () => { if (++checks > singleChecks) throw reason; };
  await assert.rejects(collect(`${settings}:planes=7`, budget), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("bounds and cancels the extra work of sorting many qualifying blocks", async () => {
  const whole = new MediaBudgetTracker();
  let wholeChecks = 0;
  whole.checkCpu = () => { wholeChecks++; };
  await collect("high=0.5:low=0.05:radius=8", whole);
  for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const reason = new Error("pooling interrupted");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === wholeChecks + 1) {
        if (cancel) setTimeout(() => controller.abort(reason), 0);
        else throw reason;
      }
    };
    await assert.rejects(collect(settings, budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("bounds pooled frame and mean diagnostics cumulatively", async () => {
  for (const logLevel of [32, 40]) {
    const budget = new MediaBudgetTracker({ maxOutputBytes: logLevel === 32 ? 1 : 50 });
    const writes: string[] = [];
    const frames = blurdetect([frame(), frame()], settings, "yuv444p", budget,
      { logLevel, async write(text) { writes.push(text); } });
    await assert.rejects(async () => { for await (const value of frames) assert.ok(value); }, { limitName: "maxOutputBytes" });
    assert.equal(writes.length, logLevel === 32 ? 0 : 1);
    assert.ok(writes.every(text => !text.includes("mean")));
  }
});
