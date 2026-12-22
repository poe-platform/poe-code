import assert from "node:assert/strict";
import { it } from "node:test";
import { avccToAnnexB } from "./codecs.js";
import { MediaBudgetTracker } from "./types.js";

it("retains leading SEI before injected parameter sets and uses short slice prefixes", () => {
  const data = new Uint8Array([0, 0, 0, 2, 6, 128, 0, 0, 0, 2, 101, 128, 0, 0, 0, 2, 101, 64]);
  assert.deepEqual(avccToAnnexB(data, 4, { sps: [new Uint8Array([103, 128])], pps: [new Uint8Array([104, 128])] }),
    new Uint8Array([0, 0, 0, 1, 6, 128, 0, 0, 0, 1, 103, 128, 0, 0, 0, 1, 104, 128,
      0, 0, 1, 101, 128, 0, 0, 1, 101, 64]));
});

it("charges converted bytes before allocation and checks work on both passes", () => {
  const data = new Uint8Array([2, 101, 128]);
  for (const limits of [{ maxMemoryBytes: 5 }, { maxOutputBytes: 5 }, { maxCpuMs: -1 }]) {
    assert.throws(() => avccToAnnexB(data, 1, undefined, new MediaBudgetTracker(limits)),
      { name: "MediaLimitExceededError" });
  }
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 6, maxOutputBytes: 6 });
  assert.equal(avccToAnnexB(data, 1, undefined, budget).length, 6);
  assert.equal(budget.getStats().currentMemoryBytes, 6);
  budget.releaseMemory(6);
  let checks = 0;
  budget.checkCpu = () => { checks++; };
  avccToAnnexB(data, 1, undefined, budget);
  assert.equal(checks, 4);
});

it("keeps a long first prefix and long in-band parameter-set prefixes", () => {
  assert.deepEqual(avccToAnnexB(new Uint8Array([2, 6, 128, 2, 103, 128, 2, 104, 128, 2, 65, 128]), 1),
    new Uint8Array([0, 0, 0, 1, 6, 128, 0, 0, 0, 1, 103, 128, 0, 0, 0, 1, 104, 128, 0, 0, 1, 65, 128]));
});
