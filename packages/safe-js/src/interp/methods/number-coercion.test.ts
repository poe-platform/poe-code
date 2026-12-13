import { describe, expect, it } from "vitest";
import { run } from "../../core.js";
import { Budget } from "../budget.js";
import { createSandboxClosure } from "../values.js";
import { callNumberMethod } from "./number.js";

// Native number formatting observations recorded with Node.js 26.15.0.
const methods = [
  ["toFixed", "12.35", "12", ["RangeError", "RangeError", "RangeError"]],
  ["toPrecision", "12", "12.345", ["NaN", "Infinity", "-Infinity"]],
  ["toExponential", "1.23e+1", "1.2345e+1", ["NaN", "Infinity", "-Infinity"]],
  ["toString", "1100.0101100001010001111010111000010100011110101110001", "12.345", ["RangeError", "RangeError", "RangeError"]]
] as const;

describe.each(methods)("Number.%s argument coercion", (method, formatted, omitted, outOfRange) => {
  it.each([
    ["{valueOf(){seen.push('value');return 2}}", [formatted, ["value"]]],
    ["{valueOf(){seen.push('value');return {}},toString(){seen.push('string');return '2'}}", [formatted, ["value", "string"]]],
    ["Object.create({valueOf(){seen.push('inherited');return 2}})", [formatted, ["inherited"]]],
    ["{valueOf:7,toString(){seen.push('string');return '2'}}", [formatted, ["string"]]],
    ["{digits:2,valueOf(){seen.push(this===argument);return this.digits}}", [formatted, [true]]],
    ["{async valueOf(){seen.push('value');return 9},toString(){seen.push('string');return '2'}}", [formatted, ["value", "string"]]],
    ["{valueOf(){seen.push('throw');throw marker}}", [true, undefined, ["throw"]]],
    ["{valueOf(){seen.push('value');return {}},toString(){seen.push('string');return {}}}", [false, "TypeError", ["value", "string"]]]
  ] as const)("matches native hooks: %s", async (argument, expected) => {
    const source = `const seen=[];const marker={id:1};const argument=${argument};
      try{return [(12.345).${method}(argument),seen]}
      catch(error){return [error===marker,error.name,seen]}`;
    expect(await run(source)).toMatchObject({ ok: true, returnValue: expected });
  });

  it.each(["direct", "call", "apply", "bind"])("coerces through %s invocation", async invocation => {
    const expression = invocation === "direct" ? `(12.345).${method}(argument)`
      : invocation === "call" ? "format.call(12.345,argument)"
      : invocation === "apply" ? "format.apply(12.345,[argument])"
      : "format.bind(12.345,argument)()";
    const source = `const seen=[];const argument={valueOf(){seen.push('once');return 2}};
      const format=(1).${method};return [${expression},seen]`;
    expect(await run(source)).toMatchObject({ ok: true, returnValue: [formatted, ["once"]] });
  });

  it.each([
    ["NaN", outOfRange[0]],
    ["Infinity", outOfRange[1]],
    ["-Infinity", outOfRange[2]],
    ["12.345", "RangeError"]
  ] as const)("preserves validation order for %s", async (value, expected) => {
    const source = `const seen=[];const argument={valueOf(){seen.push('coerce');return 101}};
      try{return [(${value}).${method}(argument),seen]}
      catch(error){return [error.name,seen]}`;
    expect(await run(source)).toMatchObject({ ok: true, returnValue: [expected, ["coerce"]] });
  });

  it.each([
    ["NaN", outOfRange[0]],
    ["Infinity", outOfRange[1]],
    ["-Infinity", outOfRange[2]]
  ] as const)("matches primitive range handling for %s", async (value, expected) => {
    const source = `try{return (${value}).${method}(101)}catch(error){return error.name}`;
    expect(await run(source)).toMatchObject({ ok: true, returnValue: expected });
  });

  it("rejects an invalid receiver before argument coercion", async () => {
    const source = `const seen=[];const argument={valueOf(){seen.push('coerce');return 2}};
      try{(1).${method}.call('1',argument)}catch(error){return [error.name,seen]}`;
    expect(await run(source)).toMatchObject({ ok: true, returnValue: ["TypeError", []] });
  });

  it("preserves a RangeError thrown by the guest hook", async () => {
    const source = `const marker=new RangeError('guest hook');
      try{(1).${method}({valueOf(){throw marker}})}
      catch(error){return [error===marker,error.name,error.message]}`;
    expect(await run(source)).toMatchObject({ ok: true, returnValue: [true, "RangeError", "guest hook"] });
  });

  it("ignores extra arguments and preserves omitted/undefined arguments", async () => {
    const source = `const unused={valueOf(){throw 'unused'}};
      return [(12.345).${method}(2,unused),(12.345).${method}(),(12.345).${method}(undefined)]`;
    expect(await run(source)).toMatchObject({ ok: true, returnValue: [formatted, omitted, omitted] });
  });
});

describe("Number formatting budgets", () => {
  it("retains an argument needed by the fallback hook after its binding is cleared", async () => {
    const source = `let argument={payload:'x'.repeat(4000),
      valueOf:()=>{argument=null;const temporary='y'.repeat(4000);return {}},
      toString(){return '2'}};return (12.345).toFixed(argument)`;
    await expect(run(source, { budget: new Budget({ dataSize: 6000 }) })).rejects.toMatchObject({ code: "budgetExceeded", budget: "dataSize" });
    expect(await run(source, { budget: new Budget({ dataSize: 14000 }) })).toMatchObject({ ok: true, returnValue: "12.35" });
  });

  it.each([false, true])("releases its retained argument after coercion failure=%s", async fail => {
    const budget = new Budget();
    const observed: boolean[] = [];
    const argument = { valueOf: createSandboxClosure({ call: () => 2 }) };
    const execution = callNumberMethod(12.345, "toFixed", [argument], budget, {
      stack: [], thisValue: undefined,
      invokeClosure: async () => {
        observed.push([...budget.retainedValues()].includes(argument));
        if (fail) throw new Error("coercion failed");
        return 2;
      }
    });
    if (fail) await expect(execution).rejects.toThrow("coercion failed");
    else expect(await execution).toBe("12.35");
    expect(observed).toEqual([true]);
    expect([...budget.retainedValues()]).toEqual([]);
  });

  it("keeps step exhaustion fatal inside a coercion hook", async () => {
    const source = "try{return (1).toFixed({valueOf(){while(true){}return 2}})}catch(error){return 'caught'}";
    await expect(run(source, { budget: new Budget({ maxSteps: 100 }) })).rejects.toMatchObject({ code: "budgetExceeded", budget: "steps" });
  });
});
