import {expect, it, vi} from "vitest";
import {Budget} from "../budget.js";
import {createReflectionFrame} from "../reflection-frame.js";
import {createSandboxClosure} from "../values.js";
import {parseJson} from "./json-parse.js";

it.each([false, true])("checks a deadline after a completed reviver property change (remove=%s)", async remove => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
  const calls: string[] = [];
  const frame = createReflectionFrame("JSON.parse");
  const reconcileData = vi.fn();
  const context = {stack: [], thisValue: undefined, reflectionFrame: frame, reconcileData};
  const reviver = createSandboxClosure({call: ([key, value]) => {
    calls.push(key as string);
    if (key === "a") {
      clock.mockReturnValue(3000);
      return remove ? undefined : 9;
    }
    return value;
  }});
  try {
    for (let cycle = 0; cycle < 2; cycle++) {
      await expect(parseJson('{"a":1,"b":2}', reviver, new Budget({deadline: 2000}), context))
        .rejects.toMatchObject({budget: "deadline", current: 3000, limit: 2000});
      expect(calls).toEqual(["a"]);
      expect(reconcileData).not.toHaveBeenCalled();
    }
    expect(await parseJson('{"a":1,"b":2}', reviver, new Budget({deadline: 4000}), context))
      .toEqual(remove ? {b: 2} : {a: 9, b: 2});
    expect(calls).toEqual(["a", "b", ""]);
  } finally {clock.mockRestore();}
});

it("checks expiry after measurement before invoking another reviver", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
  const calls: string[] = [];
  const reviver = createSandboxClosure({call: ([key, value]) => {calls.push(key as string); return value;}});
  const context = {stack: [], thisValue: undefined, reflectionFrame: createReflectionFrame("JSON.parse"),
    reconcileData: () => {clock.mockReturnValue(3000);}};
  try {
    await expect(parseJson('{"a":1,"b":2}', reviver, new Budget({deadline: 2000}), context))
      .rejects.toMatchObject({budget: "deadline"});
    expect(calls).toEqual(["a"]);
    expect(await parseJson('{"a":1,"b":2}', reviver, new Budget({deadline: 4000}), context)).toEqual({a: 1, b: 2});
    expect(calls).toEqual(["a", "b", ""]);
  } finally {clock.mockRestore();}
});

it("honors an acquired deadline without changing step accounting", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
  const budget = new Budget();
  const exceeded = vi.fn();
  const release = budget.acquireDeadline(2000, exceeded);
  const reviver = createSandboxClosure({call: ([, value]) => {clock.mockReturnValue(3000); return value;}});
  try {
    await expect(parseJson("1", reviver, budget)).rejects.toMatchObject({budget: "deadline"});
    expect(exceeded).toHaveBeenCalledOnce();
    const failedSteps = budget.stepsUsed;
    release();
    budget.stepsUsed = 0;
    expect(await parseJson("1", reviver, budget)).toBe(1);
    expect(budget.stepsUsed).toBe(failedSteps);
  } finally {release(); clock.mockRestore();}
});

it.each(["all", "deadline"])("honors suspended %s checks during reviver reconciliation", async kind => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(3000);
  const budget = new Budget({deadline: 2000});
  const release = kind === "all" ? budget.suspendChecks() : budget.suspendDeadlineChecks();
  try {
    expect(await parseJson('{"a":1}', createSandboxClosure({call: ([, value]) => value}), budget)).toEqual({a: 1});
  } finally {release(); clock.mockRestore();}
});
