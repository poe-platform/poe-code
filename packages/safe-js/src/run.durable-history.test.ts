import {expect, it} from "vitest";
import {Budget, dump, run} from "./index.js";

const source = 'await 0; for (let i = 0; i < count; i++) await Promise.resolve(i); return "done";';

it("does not retain completed promise scheduling history in a new durable run", async () => {
  const peaks: number[] = [];
  for (const count of [10, 100]) {
    const budget = new Budget();
    const result = await run(source, {budget, bindings: {count}});
    expect(result).toMatchObject({ok: true, returnValue: "done"});
    peaks.push(budget.peakDataSize);
    expect(result.snapshot.promiseReplay).toBeUndefined();
  }
  expect(peaks[1]).toBe(peaks[0]);
});

it("finishes a bounded await loop without retaining settled history", async () => {
  await expect(run(source, {budget: new Budget({dataSize: 2200}), bindings: {count: 250}}))
    .resolves.toMatchObject({ok: true, returnValue: "done"});
});

it("continues a durable checkpoint without creating a second scheduling history", async () => {
  const original = run(source, {bindings: {count: 100}});
  const snapshot = JSON.parse(await dump(original));
  expect(await original).toMatchObject({ok: true, returnValue: "done"});
  const result = await run(source, {snapshot});
  expect(result).toMatchObject({ok: true, returnValue: "done"});
  expect(result.snapshot.promiseReplay).toBeUndefined();
});
