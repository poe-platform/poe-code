import { describe, expect, it } from "vitest";
import { run } from "../../core.js";
import { Budget } from "../budget.js";
import { createSandboxClosure, createSandboxRegex } from "../values.js";
import { callRegexMethod } from "./regex.js";

// Native invocation observations recorded with Node.js 26.15.0.

describe.each(["exec", "test"])("RegExp.%s invocation", method => {
  it.each([
    ["/a/g", [[["a"], 0, "aba"], 0, 1], [true, 0, 1]],
    ["/b/g", [[["b"], 1, "aba"], 0, 2], [true, 0, 2]],
    ["null", ["TypeError", 0], ["TypeError", 0]],
    ["undefined", ["TypeError", 0], ["TypeError", 0]],
    ["1", ["TypeError", 0], ["TypeError", 0]],
    ["true", ["TypeError", 0], ["TypeError", 0]],
    ["'a'", ["TypeError", 0], ["TypeError", 0]],
    ["{}", ["TypeError", 0], ["TypeError", 0]],
    ["[]", ["TypeError", 0], ["TypeError", 0]],
    ["function(){}", ["TypeError", 0], ["TypeError", 0]]
  ] as const)("honors receiver %s", async (receiver, expectedExec, expectedTest) => {
    const source = `const lookup=/a/g;const target=${receiver};
      try{const result=lookup.${method}.call(target,'aba');return [result===null?null:${method === "exec" ? "[Array.from(result),result.index,result.input]" : "result"},lookup.lastIndex,target.lastIndex]}
      catch(error){return [error.name,lookup.lastIndex]}`;
    expect(await run(source)).toMatchObject({ ok: true, returnValue: method === "exec" ? expectedExec : expectedTest });
  });

  it.each([
    ["direct", [[["a"], 0], 1, 0], [true, 1, 0]],
    ["call", [[["a"], 0], 1, 0], [true, 1, 0]],
    ["apply", [[["a"], 0], 1, 0], [true, 1, 0]],
    ["bind", [[["a"], 0], 1, 0], [true, 1, 0]],
    ["bare", ["TypeError", 0, 0], ["TypeError", 0, 0]]
  ] as const)("supports %s calls", async (invocation, expectedExec, expectedTest) => {
    const call = invocation === "direct" ? `target.${method}('aba')`
      : invocation === "call" ? "saved.call(target,'aba')"
      : invocation === "apply" ? "saved.apply(target,['aba'])"
      : invocation === "bind" ? "saved.bind(target)('aba')" : "saved('aba')";
    const source = `const lookup=/z/g;const target=/a/g;const saved=lookup.${method};
      try{const result=${call};return [result===null?null:${method === "exec" ? "[Array.from(result),result.index]" : "result"},target.lastIndex,lookup.lastIndex]}
      catch(error){return [error.name,target.lastIndex,lookup.lastIndex]}`;
    expect(await run(source)).toMatchObject({ ok: true, returnValue: method === "exec" ? expectedExec : expectedTest });
  });

  it.each([
    ["undefined", [null, 0, []], [false, 0, []]],
    ["null", [null, 0, []], [false, 0, []]],
    ["123", [null, 0, []], [false, 0, []]],
    ["true", [null, 0, []], [false, 0, []]],
    ["'aba'", [[["a"], 0, "aba"], 1, []], [true, 1, []]],
    ["['a']", [[["a"], 0, "a"], 1, []], [true, 1, []]],
    ["[]", [null, 0, []], [false, 0, []]],
    ["{}", [null, 0, []], [false, 0, []]],
    ["Object.create(null)", [false, "TypeError", 0, []], [false, "TypeError", 0, []]],
    ["{toString(){seen.push('string');return 'aba'}}", [[["a"], 0, "aba"], 1, ["string"]], [true, 1, ["string"]]],
    ["{toString(){seen.push('string');return {}},valueOf(){seen.push('value');return 'aba'}}", [[["a"], 0, "aba"], 1, ["string", "value"]], [true, 1, ["string", "value"]]],
    ["Object.create({toString(){seen.push('inherited');return 'aba'}})", [[["a"], 0, "aba"], 1, ["inherited"]], [true, 1, ["inherited"]]],
    ["{toString:7,valueOf(){seen.push('value');return 'aba'}}", [[["a"], 0, "aba"], 1, ["value"]], [true, 1, ["value"]]],
    ["{async toString(){seen.push('async');return 'ignored'},valueOf(){seen.push('value');return 'aba'}}", [[["a"], 0, "aba"], 1, ["async", "value"]], [true, 1, ["async", "value"]]],
    ["{toString(){throw marker}}", [true, undefined, 0, []], [true, undefined, 0, []]],
    ["{toString(){return {}},valueOf(){return {}}}", [false, "TypeError", 0, []], [false, "TypeError", 0, []]]
  ] as const)("coerces input %s", async (input, expectedExec, expectedTest) => {
    const source = `const seen=[];const marker={id:1};const target=/a/g;const input=${input};
      try{const result=target.${method}(input);return [result===null?null:${method === "exec" ? "[Array.from(result),result.index,result.input]" : "result"},target.lastIndex,seen]}
      catch(error){return [error===marker,error.name,target.lastIndex,seen]}`;
    expect(await run(source)).toMatchObject({ ok: true, returnValue: method === "exec" ? expectedExec : expectedTest });
  });

  it.each([
    ["{}", ["TypeError", []], ["TypeError", ["string"]]],
    ["null", ["TypeError", []], ["TypeError", []]],
    ["1", ["TypeError", []], ["TypeError", []]]
  ] as const)("preserves rejection order for receiver %s", async (receiver, expectedExec, expectedTest) => {
    const source = `const seen=[];try{/a/.${method}.call(${receiver},{toString(){seen.push('string');return 'a'}})}catch(error){return [error.name,seen]}`;
    expect(await run(source)).toMatchObject({ ok: true, returnValue: method === "exec" ? expectedExec : expectedTest });
  });

  it("coerces input before reading the execution cursor", async () => {
    const source = `const target=/a/g;target.lastIndex=2;const result=target.${method}({toString(){target.lastIndex=0;return 'aba'}});
      return [${method === "exec" ? "result.index" : "result"},target.lastIndex]`;
    expect(await run(source)).toMatchObject({ ok: true, returnValue: method === "exec" ? [0, 1] : [true, 1] });
  });
});

describe("RegExp.test custom exec", () => {
  it.each([
    ["null", [false, ["string", [true, "a"]]]],
    ["[]", [true, ["string", [true, "a"]]]],
    ["{}", [true, ["string", [true, "a"]]]],
    ["function(){}", [true, ["string", [true, "a"]]]],
    ["Promise.resolve(null)", [true, ["string", [true, "a"]]]],
    ["undefined", ["TypeError", ["string", [true, "a"]]]],
    ["false", ["TypeError", ["string", [true, "a"]]]],
    ["0", ["TypeError", ["string", [true, "a"]]]],
    ["'match'", ["TypeError", ["string", [true, "a"]]]]
  ] as const)("checks the custom result %s", async (returned, expected) => {
    const source = `const seen=[];const target={exec(value){seen.push([this===target,value]);return ${returned}}};
      try{return [/a/.test.call(target,{toString(){seen.push('string');return 'a'}}),seen]}
      catch(error){return [error.name,seen]}`;
    expect(await run(source)).toMatchObject({ ok: true, returnValue: expected });
  });

  it("looks up exec after coercion and follows its prototype", async () => {
    const source = `const seen=[];const prototype={exec(){throw 'old'}};const target=Object.create(prototype);
      return [/a/.test.call(target,{toString(){prototype.exec=function(value){seen.push([this===target,value]);return null};return 'a'}}),seen]`;
    expect(await run(source)).toMatchObject({ ok: true, returnValue: [false, [[true, "a"]]] });
  });

  it("supports callable receivers with their own exec", async () => {
    const source = "const target=function(){};target.exec=function(value){return value==='a'?{}:null};return /z/.test.call(target,'a')";
    expect(await run(source)).toMatchObject({ ok: true, returnValue: true });
  });

  it("preserves a thrown custom value", async () => {
    const source = "const marker={id:1};try{/a/.test.call({exec(){throw marker}},'a')}catch(error){return error===marker}";
    expect(await run(source)).toMatchObject({ ok: true, returnValue: true });
  });

  it("does not await an async custom exec result", async () => {
    const source = "const seen=[];const target={async exec(){seen.push('exec');return null}};return [/a/.test.call(target,'a'),seen]";
    expect(await run(source)).toMatchObject({ ok: true, returnValue: [true, ["exec"]] });
  });

  it.each(["undefined", "null", "0", "'exec'"])("rejects an unbranded receiver with non-callable exec %s", async exec => {
    const source = `const seen=[];try{/a/.test.call({exec:${exec}},{toString(){seen.push('string');return 'a'}})}catch(error){return [error.name,seen]}`;
    expect(await run(source)).toMatchObject({ ok: true, returnValue: ["TypeError", ["string"]] });
  });
});

describe("RegExp method admission", () => {
  it.each(["exec", "test"] as const)("retains the input during %s fallback coercion", async method => {
    const source = `let input={payload:'x'.repeat(4000),toString:()=>{input=null;const temporary='y'.repeat(4000);return {}},valueOf(){return 'a'}};
      return /a/.${method}(input)${method === "exec" ? "[0]" : ""}`;
    await expect(run(source, { budget: new Budget({ dataSize: 6000 }) })).rejects.toMatchObject({ code: "budgetExceeded", budget: "dataSize" });
    expect(await run(source, { budget: new Budget({ dataSize: 14000 }) })).toMatchObject({ ok: true, returnValue: method === "exec" ? "a" : true });
  });

  it("retains the custom receiver during input coercion", async () => {
    const source = "let receiver={payload:'x'.repeat(4000),exec(){return null}};return /a/.test.call(receiver,{toString(){receiver=null;const temporary='y'.repeat(4000);return 'a'}})";
    await expect(run(source, { budget: new Budget({ dataSize: 6000 }) })).rejects.toMatchObject({ code: "budgetExceeded", budget: "dataSize" });
    expect(await run(source, { budget: new Budget({ dataSize: 14000 }) })).toMatchObject({ ok: true, returnValue: false });
  });

  it("preserves existing produced-input accounting during custom exec", async () => {
    const source = "try{/a/.test.call({exec(){const temporary='y'.repeat(4000);throw 'exec failed'}},{toString(){return 'x'.repeat(4000)}})}catch(error){return error}";
    await expect(run(source, { budget: new Budget({ dataSize: 6000 }) })).rejects.toMatchObject({ code: "budgetExceeded", budget: "dataSize" });
    expect(await run(source, { budget: new Budget({ dataSize: 14000 }) })).toMatchObject({ ok: true, returnValue: "exec failed" });
  });

  it.each([false, true])("releases retained values after coercion failure=%s", async fail => {
    const budget = new Budget();
    const target = createSandboxRegex("a");
    const observed: boolean[] = [];
    const input = { toString: createSandboxClosure({ call: () => {
      const retained = [...budget.retainedValues()];
      observed.push(retained.includes(target) && retained.includes(input));
      if (fail) throw new Error("coercion failed");
      return "a";
    } }) };
    const execution = callRegexMethod(target, "exec", [input], budget);
    if (fail) await expect(execution).rejects.toThrow("coercion failed");
    else expect(await execution).toEqual(Object.assign(["a"], { index: 0, input: "a", groups: undefined }));
    expect(observed).toEqual([true]);
    expect([...budget.retainedValues()]).toEqual([]);
    expect(budget.currentDataSize).toBe(0);
  });

  it("keeps custom exec exhaustion fatal", async () => {
    await expect(run("try{return /a/.test.call({exec(){while(true){}return null}},'a')}catch(error){return 'caught'}", {
      budget: new Budget({ maxSteps: 100 })
    })).rejects.toMatchObject({ code: "budgetExceeded", budget: "steps" });
  });
});
