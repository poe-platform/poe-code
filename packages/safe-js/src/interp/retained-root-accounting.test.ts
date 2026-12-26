import { describe, expect, it } from "vitest";
import { Budget, createRealm, run } from "../core.js";
import { parse } from "../parse.js";
import { interpret } from "./interpreter.js";

describe("interpreter retained-root accounting", () => {
  it.each([
    [["x".repeat(100)], 100],
    [["x".repeat(100), "y".repeat(25)], 125],
    [["x".repeat(50), "x".repeat(50)], 100]
  ] as const)("counts each registered string root once: %j", async (values, expected) => {
    const baseline = new Budget({dataSize: Number.MAX_SAFE_INTEGER});
    const baselineRealm = createRealm({budget: baseline});
    try {await baselineRealm.evaluate("return 7");} finally {await baselineRealm.close();}
    const budget = new Budget({ dataSize: baseline.peakDataSize + 150 });
    const realm = createRealm({ budget });
    const owners = values.map(() => ({}));
    for (const [index, owner] of owners.entries()) budget.setRetainedValues(owner, () => [values[index]]);
    try {
      expect(await realm.evaluate("return 7")).toMatchObject({ ok: true, returnValue: 7 });
      expect(budget.peakDataSize - baseline.peakDataSize).toBe(expected);
    } finally {
      for (const owner of owners) budget.setRetainedValues(owner, undefined);
      await realm.close();
    }
  });

  it.each([
    "return 7",
    "function value(){return 7}return value()",
    "async function value(){return 7}return await value()"
  ])("counts registered roots once when a public run completes: %s", async (source) => {
    const baseline = new Budget({ dataSize: Number.MAX_SAFE_INTEGER });
    await run(`retain();${source}`, { budget: baseline, bindings: { retain: () => undefined } });
    const limit = baseline.peakDataSize + 2000;
    const budget = new Budget({ dataSize: limit });
    const owner = {};
    try {
      expect(await run(`retain();${source}`, {
        budget,
        bindings: {
          retain: () => { budget.setRetainedValues(owner, () => ["x".repeat(2000)]); }
        }
      })).toMatchObject({ ok: true, returnValue: 7 });
      expect(budget.peakDataSize).toBe(limit);
    } finally {
      budget.setRetainedValues(owner, undefined);
    }
    const insufficient = new Budget({ dataSize: limit - 1 });
    try {
      await expect(run(`retain();${source}`, {
        budget: insufficient,
        bindings: {
          retain: () => { insufficient.setRetainedValues(owner, () => ["x".repeat(2000)]); }
        }
      })).rejects.toMatchObject({ code: "budgetExceeded", budget: "dataSize", current: limit, limit: limit - 1 });
    } finally {
      insufficient.setRetainedValues(owner, undefined);
    }
  });

  it("still rejects a single retained root above the limit", async () => {
    const baseline = new Budget({dataSize: Number.MAX_SAFE_INTEGER});
    await interpret(parse("return 7"), {budget: baseline});
    const budget = new Budget({ dataSize: baseline.peakDataSize + 99 });
    const owner = {};
    budget.setRetainedValues(owner, () => ["x".repeat(100)]);
    try {
      await expect(interpret(parse("return 7"), { budget }))
        .rejects.toMatchObject({ code: "budgetExceeded", budget: "dataSize", current: baseline.peakDataSize + 100, limit: baseline.peakDataSize + 99 });
    } finally {
      budget.setRetainedValues(owner, undefined);
    }
  });

  it.each([
    "return (()=>7)()",
    "function value(){return 7}return value()",
    "async function value(){return 7}return await value()"
  ])("counts registered roots once when a guest closure completes: %s", async (source) => {
    // Unlimited execution skips AST data checkpoints; calibrate the bounded profile.
    const baseline = new Budget({ dataSize: Number.MAX_SAFE_INTEGER });
    const baselineRealm = createRealm({ budget: baseline });
    const owner = {};
    baseline.setRetainedValues(owner, () => ["x".repeat(300)]);
    try {
      expect(await baselineRealm.evaluate(source)).toMatchObject({ ok: true, returnValue: 7 });
    } finally {
      baseline.setRetainedValues(owner, undefined);
      await baselineRealm.close();
    }
    const limit = baseline.peakDataSize + 300;
    const budget = new Budget({ dataSize: limit });
    const realm = createRealm({ budget });
    budget.setRetainedValues(owner, () => ["x".repeat(600)]);
    try {
      expect(await realm.evaluate(source)).toMatchObject({ ok: true, returnValue: 7 });
      expect(budget.peakDataSize).toBe(limit);
    } finally {
      budget.setRetainedValues(owner, undefined);
      await realm.close();
    }
    const insufficient = new Budget({ dataSize: limit - 1 });
    const insufficientRealm = createRealm({ budget: insufficient });
    insufficient.setRetainedValues(owner, () => ["x".repeat(600)]);
    try {
      await expect(insufficientRealm.evaluate(source)).rejects.toMatchObject({
        code: "budgetExceeded", budget: "dataSize", current: limit, limit: limit - 1
      });
    } finally {
      insufficient.setRetainedValues(owner, undefined);
      await insufficientRealm.close();
    }
  });

  it("counts registered roots once during object literal coercion", async () => {
    const source = "return Number({valueOf(){return 7}})";
    const baseline = new Budget({ dataSize: Number.MAX_SAFE_INTEGER });
    const baselineRealm = createRealm({ budget: baseline });
    const owner = {};
    baseline.setRetainedValues(owner, () => [""]);
    try {
      expect(await baselineRealm.evaluate(source)).toMatchObject({ ok: true, returnValue: 7 });
    } finally {
      baseline.setRetainedValues(owner, undefined);
      await baselineRealm.close();
    }
    const limit = baseline.peakDataSize + 300;
    const budget = new Budget({ dataSize: limit });
    const realm = createRealm({ budget });
    budget.setRetainedValues(owner, () => ["x".repeat(300)]);
    try {
      expect(await realm.evaluate(source)).toMatchObject({ ok: true, returnValue: 7 });
      expect(budget.peakDataSize).toBe(limit);
    } finally {
      budget.setRetainedValues(owner, undefined);
      await realm.close();
    }
    const insufficient = new Budget({ dataSize: limit - 1 });
    const insufficientRealm = createRealm({ budget: insufficient });
    insufficient.setRetainedValues(owner, () => ["x".repeat(300)]);
    try {
      await expect(insufficientRealm.evaluate(source)).rejects.toMatchObject({
        code: "budgetExceeded", budget: "dataSize", current: limit, limit: limit - 1
      });
    } finally {
      insufficient.setRetainedValues(owner, undefined);
      await insufficientRealm.close();
    }
  });
});
