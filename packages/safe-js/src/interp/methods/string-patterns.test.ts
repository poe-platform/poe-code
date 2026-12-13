import { describe, expect, it } from "vitest";
import { run } from "../../core.js";
import { Budget } from "../budget.js";
import { CompileScope } from "../regex/compile-guard.js";
import { createSandboxClosure } from "../values.js";
import { callStringMethod } from "./string.js";
import { isSandboxRegExpIterator } from "../regexp-iterator.js";
import { nextRegExpIterator } from "./regexp-iterator.js";

const methods = ["search", "match", "matchAll"] as const;

// Expected values recorded with Node.js 26.15.0 (V8 14.6.202.34-node.58).
describe.each(methods)("String.%s pattern construction", method => {
  it.each([
    ["'t'", {search: [2, []], match: [[["t"], 2, " Otter 123 null true false "], []], matchAll: [[[["t"], 2, " Otter 123 null true false "], [["t"], 3, " Otter 123 null true false "], [["t"], 16, " Otter 123 null true false "]], []]}],
    ["'[a-z]+'", {search: [2, []], match: [[["tter"], 2, " Otter 123 null true false "], []], matchAll: [[[["tter"], 2, " Otter 123 null true false "], [["null"], 11, " Otter 123 null true false "], [["true"], 16, " Otter 123 null true false "], [["false"], 21, " Otter 123 null true false "]], []]}],
    ["'(t)(x)?'", {search: [2, []], match: [[["t", "t", undefined], 2, " Otter 123 null true false "], []], matchAll: [[[["t", "t", undefined], 2, " Otter 123 null true false "], [["t", "t", undefined], 3, " Otter 123 null true false "], [["t", "t", undefined], 16, " Otter 123 null true false "]], []]}],
    ["'missing'", {search: [-1, []], match: [null, []], matchAll: [[], []]}],
    ["''", {search: [0, []], match: [[[""], 0, " Otter 123 null true false "], []], matchAll: [[[[""], 0, " Otter 123 null true false "], [[""], 1, " Otter 123 null true false "], [[""], 2, " Otter 123 null true false "], [[""], 3, " Otter 123 null true false "], [[""], 4, " Otter 123 null true false "], [[""], 5, " Otter 123 null true false "], [[""], 6, " Otter 123 null true false "], [[""], 7, " Otter 123 null true false "], [[""], 8, " Otter 123 null true false "], [[""], 9, " Otter 123 null true false "], [[""], 10, " Otter 123 null true false "], [[""], 11, " Otter 123 null true false "], [[""], 12, " Otter 123 null true false "], [[""], 13, " Otter 123 null true false "], [[""], 14, " Otter 123 null true false "], [[""], 15, " Otter 123 null true false "], [[""], 16, " Otter 123 null true false "], [[""], 17, " Otter 123 null true false "], [[""], 18, " Otter 123 null true false "], [[""], 19, " Otter 123 null true false "], [[""], 20, " Otter 123 null true false "], [[""], 21, " Otter 123 null true false "], [[""], 22, " Otter 123 null true false "], [[""], 23, " Otter 123 null true false "], [[""], 24, " Otter 123 null true false "], [[""], 25, " Otter 123 null true false "], [[""], 26, " Otter 123 null true false "], [[""], 27, " Otter 123 null true false "]], []]}],
    ["undefined", {search: [0, []], match: [[[""], 0, " Otter 123 null true false "], []], matchAll: [[[[""], 0, " Otter 123 null true false "], [[""], 1, " Otter 123 null true false "], [[""], 2, " Otter 123 null true false "], [[""], 3, " Otter 123 null true false "], [[""], 4, " Otter 123 null true false "], [[""], 5, " Otter 123 null true false "], [[""], 6, " Otter 123 null true false "], [[""], 7, " Otter 123 null true false "], [[""], 8, " Otter 123 null true false "], [[""], 9, " Otter 123 null true false "], [[""], 10, " Otter 123 null true false "], [[""], 11, " Otter 123 null true false "], [[""], 12, " Otter 123 null true false "], [[""], 13, " Otter 123 null true false "], [[""], 14, " Otter 123 null true false "], [[""], 15, " Otter 123 null true false "], [[""], 16, " Otter 123 null true false "], [[""], 17, " Otter 123 null true false "], [[""], 18, " Otter 123 null true false "], [[""], 19, " Otter 123 null true false "], [[""], 20, " Otter 123 null true false "], [[""], 21, " Otter 123 null true false "], [[""], 22, " Otter 123 null true false "], [[""], 23, " Otter 123 null true false "], [[""], 24, " Otter 123 null true false "], [[""], 25, " Otter 123 null true false "], [[""], 26, " Otter 123 null true false "], [[""], 27, " Otter 123 null true false "]], []]}],
    ["null", {search: [11, []], match: [[["null"], 11, " Otter 123 null true false "], []], matchAll: [[[["null"], 11, " Otter 123 null true false "]], []]}],
    ["123", {search: [7, []], match: [[["123"], 7, " Otter 123 null true false "], []], matchAll: [[[["123"], 7, " Otter 123 null true false "]], []]}],
    ["true", {search: [16, []], match: [[["true"], 16, " Otter 123 null true false "], []], matchAll: [[[["true"], 16, " Otter 123 null true false "]], []]}],
    ["false", {search: [21, []], match: [[["false"], 21, " Otter 123 null true false "], []], matchAll: [[[["false"], 21, " Otter 123 null true false "]], []]}],
    ["['t']", {search: [2, []], match: [[["t"], 2, " Otter 123 null true false "], []], matchAll: [[[["t"], 2, " Otter 123 null true false "], [["t"], 3, " Otter 123 null true false "], [["t"], 16, " Otter 123 null true false "]], []]}],
    ["[]", {search: [0, []], match: [[[""], 0, " Otter 123 null true false "], []], matchAll: [[[[""], 0, " Otter 123 null true false "], [[""], 1, " Otter 123 null true false "], [[""], 2, " Otter 123 null true false "], [[""], 3, " Otter 123 null true false "], [[""], 4, " Otter 123 null true false "], [[""], 5, " Otter 123 null true false "], [[""], 6, " Otter 123 null true false "], [[""], 7, " Otter 123 null true false "], [[""], 8, " Otter 123 null true false "], [[""], 9, " Otter 123 null true false "], [[""], 10, " Otter 123 null true false "], [[""], 11, " Otter 123 null true false "], [[""], 12, " Otter 123 null true false "], [[""], 13, " Otter 123 null true false "], [[""], 14, " Otter 123 null true false "], [[""], 15, " Otter 123 null true false "], [[""], 16, " Otter 123 null true false "], [[""], 17, " Otter 123 null true false "], [[""], 18, " Otter 123 null true false "], [[""], 19, " Otter 123 null true false "], [[""], 20, " Otter 123 null true false "], [[""], 21, " Otter 123 null true false "], [[""], 22, " Otter 123 null true false "], [[""], 23, " Otter 123 null true false "], [[""], 24, " Otter 123 null true false "], [[""], 25, " Otter 123 null true false "], [[""], 26, " Otter 123 null true false "], [[""], 27, " Otter 123 null true false "]], []]}],
    ["{toString(){seen.push('string');return 't'}}", {search: [2, ["string"]], match: [[["t"], 2, " Otter 123 null true false "], ["string"]], matchAll: [[[["t"], 2, " Otter 123 null true false "], [["t"], 3, " Otter 123 null true false "], [["t"], 16, " Otter 123 null true false "]], ["string"]]}],
    ["{toString(){seen.push('string');return {}},valueOf(){seen.push('value');return 't'}}", {search: [2, ["string", "value"]], match: [[["t"], 2, " Otter 123 null true false "], ["string", "value"]], matchAll: [[[["t"], 2, " Otter 123 null true false "], [["t"], 3, " Otter 123 null true false "], [["t"], 16, " Otter 123 null true false "]], ["string", "value"]]}],
    ["Object.create({toString(){seen.push('inherited');return 't'}})", {search: [2, ["inherited"]], match: [[["t"], 2, " Otter 123 null true false "], ["inherited"]], matchAll: [[[["t"], 2, " Otter 123 null true false "], [["t"], 3, " Otter 123 null true false "], [["t"], 16, " Otter 123 null true false "]], ["inherited"]]}],
    ["{toString:7,valueOf(){seen.push('value');return 't'}}", {search: [2, ["value"]], match: [[["t"], 2, " Otter 123 null true false "], ["value"]], matchAll: [[[["t"], 2, " Otter 123 null true false "], [["t"], 3, " Otter 123 null true false "], [["t"], 16, " Otter 123 null true false "]], ["value"]]}],
    ["{async toString(){seen.push('string');return 'ignored'},valueOf(){seen.push('value');return 't'}}", {search: [2, ["string", "value"]], match: [[["t"], 2, " Otter 123 null true false "], ["string", "value"]], matchAll: [[[["t"], 2, " Otter 123 null true false "], [["t"], 3, " Otter 123 null true false "], [["t"], 16, " Otter 123 null true false "]], ["string", "value"]]}],
    ["{toString(){throw marker}}", {search: [true, undefined, []], match: [true, undefined, []], matchAll: [true, undefined, []]}],
    ["{toString(){return {}},valueOf(){return {}}}", {search: [false, "TypeError", []], match: [false, "TypeError", []], matchAll: [false, "TypeError", []]}],
    ["'['", {search: [false, "SyntaxError", []], match: [false, "SyntaxError", []], matchAll: [false, "SyntaxError", []]}]
  ])("matches native pattern input %s", async (pattern, results) => {
    const source = `const seen=[];const marker={id:1};const pattern=${pattern};
      try{const result=' Otter 123 null true false '.${method}(pattern);
        return [${method === "search" ? "result" : method === "match" ? "result===null?null:[Array.from(result),result.index,result.input]" : "Array.from(result).map(match=>[Array.from(match),match.index,match.input])"},seen]}
      catch(error){return [error===marker,error.name,seen]}`;
    const expected = results[method];
    expect(await run(source)).toMatchObject({ ok: true, returnValue: expected });
  });

  it.each([
    ["direct", {search: [1, ["pattern"]], match: [["t"], ["pattern"]], matchAll: [[Object.assign(["t"], {index: 1, input: "Otter", groups: undefined}), Object.assign(["t"], {index: 2, input: "Otter", groups: undefined})], ["pattern"]]}],
    ["call", {search: [1, ["pattern"]], match: [["t"], ["pattern"]], matchAll: [[Object.assign(["t"], {index: 1, input: "Otter", groups: undefined}), Object.assign(["t"], {index: 2, input: "Otter", groups: undefined})], ["pattern"]]}],
    ["apply", {search: [1, ["pattern"]], match: [["t"], ["pattern"]], matchAll: [[Object.assign(["t"], {index: 1, input: "Otter", groups: undefined}), Object.assign(["t"], {index: 2, input: "Otter", groups: undefined})], ["pattern"]]}],
    ["bind", {search: [1, ["pattern"]], match: [["t"], ["pattern"]], matchAll: [[Object.assign(["t"], {index: 1, input: "Otter", groups: undefined}), Object.assign(["t"], {index: 2, input: "Otter", groups: undefined})], ["pattern"]]}]
  ])("constructs through %s invocation", async (invocation, results) => {
    const call = invocation === "direct" ? `'Otter'.${method}(pattern)`
      : invocation === "call" ? "saved.call('Otter',pattern)"
      : invocation === "apply" ? "saved.apply('Otter',[pattern])"
      : "saved.bind('Otter',pattern)()";
    const source = `const seen=[];const pattern={toString(){seen.push('pattern');return 't'}};
      const saved='lookup'.${method};const result=${call};return [${method === "search" ? "result" : "result===null?null:Array.from(result)"},seen]`;
    const expected = results[method];
    expect(await run(source)).toMatchObject({ ok: true, returnValue: expected });
  });

  it("coerces the receiver before constructing a pattern", async () => {
    const source = `const seen=[];const receiver={toString(){seen.push('receiver');return 'Otter'}};
      const pattern={toString(){seen.push(this===pattern?'pattern':'wrong');return 't'}};
      const result='lookup'.${method}.call(receiver,pattern);
      return [${method === "search" ? "result" : "Array.from(result)"},seen]`;
    const expected = {search: [1, ["receiver", "pattern"]], match: [["t"], ["receiver", "pattern"]], matchAll: [[Object.assign(["t"], {index: 1, input: "Otter", groups: undefined}), Object.assign(["t"], {index: 2, input: "Otter", groups: undefined})], ["receiver", "pattern"]]}[method];
    expect(await run(source)).toMatchObject({ ok: true, returnValue: expected });
  });

  it("rejects null before invoking the pattern hook", async () => {
    const source = `const seen=[];const pattern={toString(){seen.push('pattern');return 't'}};
      try{'lookup'.${method}.call(null,pattern)}catch(error){return [error.name,seen]}`;
    const expected = {search: ["TypeError", []], match: ["TypeError", []], matchAll: ["TypeError", []]}[method];
    expect(await run(source)).toMatchObject({ ok: true, returnValue: expected });
  });

  it("uses intrinsic construction despite a shadowed RegExp binding", async () => {
    const source = `const RegExp=()=>{throw 'shadowed'};const result='Otter'.${method}('t');
      return ${method === "search" ? "result" : "Array.from(result)"}`;
    const expected = {search: 1, match: ["t"], matchAll: [Object.assign(["t"], {index: 1, input: "Otter", groups: undefined}), Object.assign(["t"], {index: 2, input: "Otter", groups: undefined})]}[method];
    expect(await run(source)).toMatchObject({ ok: true, returnValue: expected });
  });

  it.each([
    ["/t/g", {search: [1, 2], match: [["t", "t"], 0], matchAll: [[Object.assign(["t"], {index: 2, input: "Otter", groups: undefined})], 2]}],
    ["/t/gi", {search: [1, 2], match: [["t", "t"], 0], matchAll: [[Object.assign(["t"], {index: 2, input: "Otter", groups: undefined})], 2]}],
    ["/t/", {search: [1, 2], match: [["t"], 2], matchAll: ["TypeError", 2]}]
  ])("preserves existing regex input %s", async (pattern, results) => {
    const source = `const pattern=${pattern};pattern.lastIndex=2;
      try{const result='Otter'.${method}(pattern);return [${method === "search" ? "result" : "result===null?null:Array.from(result)"},pattern.lastIndex]}
      catch(error){return [error.name,pattern.lastIndex]}`;
    const expected = results[method];
    expect(await run(source)).toMatchObject({ ok: true, returnValue: expected });
  });
});

describe("String pattern admission and ownership", () => {
  it.each(methods)("%s rejects invalid ownership before coercing a pattern", async method => {
    for (const invalidOwner of ["foreign", "stale", "missing"] as const) {
      const budget = new Budget();
      const lease = (invalidOwner === "foreign" ? new Budget() : budget).acquireCompileOwner();
      const parent = invalidOwner === "missing" ? undefined : new CompileScope(lease.owner);
      if (invalidOwner === "stale") {
        lease.release();
        budget.reset();
      }
      let calls = 0;
      const pattern = { toString: createSandboxClosure({ call: () => { calls += 1; return "a"; } }) };
      try {
        await expect(callStringMethod("a", method, [pattern], budget, undefined, parent)).rejects.toMatchObject({ code: "reentry" });
        expect(calls).toBe(0);
        expect([...budget.retainedValues()]).toEqual([]);
        expect(budget.currentDataSize).toBe(0);
      } finally {
        parent?.dispose();
        lease.release();
      }
    }
  });

  it("retains a pattern needed by fallback coercion after its binding is cleared", async () => {
    const source = `let pattern={payload:'x'.repeat(4000),
      toString:()=>{pattern=null;const temporary='y'.repeat(4000);return {}},
      valueOf(){return 't'}};return 'Otter'.search(pattern)`;
    await expect(run(source, { budget: new Budget({ dataSize: 6000 }) })).rejects.toMatchObject({ code: "budgetExceeded", budget: "dataSize" });
    expect(await run(source, { budget: new Budget({ dataSize: 14000 }) })).toMatchObject({ ok: true, returnValue: 1 });
  });

  it.each([false, true])("releases the pattern after coercion failure=%s", async fail => {
    const budget = new Budget();
    const observed: boolean[] = [];
    const pattern = { toString: createSandboxClosure({ call: () => "t" }) };
    const execution = callStringMethod("Otter", "search", [pattern], budget, undefined, undefined, {
      stack: [], thisValue: undefined,
      invokeClosure: async () => {
        observed.push([...budget.retainedValues()].includes(pattern));
        if (fail) throw new Error("coercion failed");
        return "t";
      }
    });
    if (fail) await expect(execution).rejects.toThrow("coercion failed");
    else expect(await execution).toBe(1);
    expect(observed).toEqual([true]);
    expect([...budget.retainedValues()]).toEqual([]);
    expect(budget.currentDataSize).toBe(0);
  });

  it.each(methods)("%s preserves compile limits and cleans up failed construction", async method => {
    const budget = new Budget({ stringLength: 8 });
    await expect(callStringMethod("a", method, ["a".repeat(9)], budget)).rejects.toMatchObject({ code: "budgetExceeded", budget: "stringLength" });
    expect(budget.currentDataSize).toBe(0);
    await expect(callStringMethod("a", method, ["["], budget)).rejects.toThrow(SyntaxError);
    expect(budget.currentDataSize).toBe(0);
    expect([...budget.retainedValues()]).toEqual([]);
  });

  it("creates matchAll lazily and enforces capture output length when advancing", async () => {
    const budget = new Budget({ arrayLength: 2 });
    const iterator = await callStringMethod("aaaa", "matchAll", ["a"], budget);
    if (!isSandboxRegExpIterator(iterator)) throw new Error("Expected a RegExp iterator");
    expect(nextRegExpIterator(iterator, budget)).toMatchObject({ done: false, value: { 0: "a", index: 0 } });
    const captures = await callStringMethod("a", "matchAll", ["((a))"], budget);
    if (!isSandboxRegExpIterator(captures)) throw new Error("Expected a RegExp iterator");
    expect(() => nextRegExpIterator(captures, budget)).toThrowError(expect.objectContaining({ code: "budgetExceeded", budget: "arrayLength" }));
    await expect(run("return Array.from('aaaa'.matchAll(/a/g));", { budget: new Budget({ arrayLength: 2 }) })).rejects.toMatchObject({ code: "budgetExceeded", budget: "arrayLength" });
  });

  it("keeps a coercion loop's step exhaustion fatal", async () => {
    const source = "try{return 'a'.search({toString(){while(true){}return 'a'}})}catch(error){return 'caught'}";
    await expect(run(source, { budget: new Budget({ maxSteps: 100 }) })).rejects.toMatchObject({ code: "budgetExceeded", budget: "steps" });
  });

  describe.each([false, true])("live matching input with receiver coercion=%s", coerce => {
    it.each(methods)("retains input while %s coerces its pattern", async method => {
      const operation = coerce
        ? `''.${method}.call({toString(){return 'b'.repeat(4000)}},pattern)`
        : `('b'.repeat(4000)).${method}(pattern)`;
      const source = `const pattern={toString(){const temporary='y'.repeat(4000);return 'a'}};
        try{${operation}}catch(error){return 'caught'}return true`;
      await expect(run(source, { budget: new Budget({ dataSize: 6000 }) })).rejects.toMatchObject({ code: "budgetExceeded", budget: "dataSize" });
      expect(await run(source, { budget: new Budget({ dataSize: 14000 }) })).toMatchObject({ ok: true, returnValue: true });
    });
  });
});
