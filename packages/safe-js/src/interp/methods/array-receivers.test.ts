import { describe, expect, it } from "vitest";
import { Budget, run } from "../../core.js";
import { callArrayMethod } from "./array.js";
import { createSandboxClosure } from "../values.js";

// Expected values recorded with Node.js 26.15.0 (V8 14.6.202.34-node.58).
const methods = [
  // eslint-disable-next-line no-sparse-arrays -- Preserve holes in the recorded native result.
  ["map", "x=>x*2", [[6, 2, 4], false, [9, 8], [3, 1, 2], []], [[6, , 4], false, [9, 8], {"0": 3, "2": 2, "length": 3}, []], [[6, 2, 4], false, [3, 1, 2], []]],
  ["filter", "x=>x>1", [[3, 2], false, [9, 8], [3, 1, 2], []], [[3, 2], false, [9, 8], {"0": 3, "2": 2, "length": 3}, []], [[3, 2], false, [3, 1, 2], []]],
  ["find", "x=>x>1", [3, false, [9, 8], [3, 1, 2], []], [3, false, [9, 8], {"0": 3, "2": 2, "length": 3}, []], [3, false, [3, 1, 2], []]],
  ["findIndex", "x=>x>1", [0, false, [9, 8], [3, 1, 2], []], [0, false, [9, 8], {"0": 3, "2": 2, "length": 3}, []], [0, false, [3, 1, 2], []]],
  ["findLast", "x=>x>1", [2, false, [9, 8], [3, 1, 2], []], [2, false, [9, 8], {"0": 3, "2": 2, "length": 3}, []], [2, false, [3, 1, 2], []]],
  ["findLastIndex", "x=>x>1", [2, false, [9, 8], [3, 1, 2], []], [2, false, [9, 8], {"0": 3, "2": 2, "length": 3}, []], [2, false, [3, 1, 2], []]],
  ["some", "x=>x===1", [true, false, [9, 8], [3, 1, 2], []], [false, false, [9, 8], {"0": 3, "2": 2, "length": 3}, []], [true, false, [3, 1, 2], []]],
  ["every", "x=>x>1", [false, false, [9, 8], [3, 1, 2], []], [true, false, [9, 8], {"0": 3, "2": 2, "length": 3}, []], [false, false, [3, 1, 2], []]],
  ["reduce", "(sum,x)=>sum+x,0", [6, false, [9, 8], [3, 1, 2], []], [5, false, [9, 8], {"0": 3, "2": 2, "length": 3}, []], [6, false, [3, 1, 2], []]],
  ["reduceRight", "(sum,x)=>sum-x,0", [-6, false, [9, 8], [3, 1, 2], []], [-5, false, [9, 8], {"0": 3, "2": 2, "length": 3}, []], [-6, false, [3, 1, 2], []]],
  ["forEach", "(x,i,receiver)=>seen.push([x,i,receiver===b])", [undefined, false, [9, 8], [3, 1, 2], [[3, 0, true], [1, 1, true], [2, 2, true]]], [undefined, false, [9, 8], {"0": 3, "2": 2, "length": 3}, [[3, 0, true], [2, 2, true]]], [undefined, false, [3, 1, 2], [[3, 0, true], [1, 1, true], [2, 2, true]]]],
  ["flatMap", "x=>[x,x]", [[3, 3, 1, 1, 2, 2], false, [9, 8], [3, 1, 2], []], [[3, 3, 2, 2], false, [9, 8], {"0": 3, "2": 2, "length": 3}, []], [[3, 3, 1, 1, 2, 2], false, [3, 1, 2], []]],
  ["flat", "", [[3, 1, 2], false, [9, 8], [3, 1, 2], []], [[3, 2], false, [9, 8], {"0": 3, "2": 2, "length": 3}, []], [[3, 1, 2], false, [3, 1, 2], []]],
  ["includes", "1", [true, false, [9, 8], [3, 1, 2], []], [false, false, [9, 8], {"0": 3, "2": 2, "length": 3}, []], [true, false, [3, 1, 2], []]],
  ["indexOf", "1", [1, false, [9, 8], [3, 1, 2], []], [-1, false, [9, 8], {"0": 3, "2": 2, "length": 3}, []], [1, false, [3, 1, 2], []]],
  ["lastIndexOf", "1", [1, false, [9, 8], [3, 1, 2], []], [-1, false, [9, 8], {"0": 3, "2": 2, "length": 3}, []], [1, false, [3, 1, 2], []]],
  ["join", "'-'", ["3-1-2", false, [9, 8], [3, 1, 2], []], ["3--2", false, [9, 8], {"0": 3, "2": 2, "length": 3}, []], ["3-1-2", false, [3, 1, 2], []]],
  // eslint-disable-next-line no-sparse-arrays
  ["slice", "1", [[1, 2], false, [9, 8], [3, 1, 2], []], [[, 2], false, [9, 8], {"0": 3, "2": 2, "length": 3}, []], [[1, 2], false, [3, 1, 2], []]],
  ["concat", "[5]", [[3, 1, 2, 5], false, [9, 8], [3, 1, 2], []], [[{"0": 3, "2": 2, "length": 3}, 5], false, [9, 8], {"0": 3, "2": 2, "length": 3}, []], [[3, 1, 2, 5], false, [3, 1, 2], []]],
  // eslint-disable-next-line no-sparse-arrays
  ["splice", "1,1,7", [[1], false, [9, 8], [3, 7, 2], []], [[,], false, [9, 8], {"0": 3, "1": 7, "2": 2, "length": 3}, []], [[1], false, [3, 7, 2], []]],
  ["fill", "7,1", [[3, 7, 7], true, [9, 8], [3, 7, 7], []], [{"0": 3, "1": 7, "2": 7, "length": 3}, true, [9, 8], {"0": 3, "1": 7, "2": 7, "length": 3}, []], [[3, 7, 7], true, [3, 7, 7], []]],
  ["copyWithin", "0,1", [[1, 2, 2], true, [9, 8], [1, 2, 2], []], [{"1": 2, "2": 2, "length": 3}, true, [9, 8], {"1": 2, "2": 2, "length": 3}, []], [[1, 2, 2], true, [1, 2, 2], []]],
  ["at", "1", [1, false, [9, 8], [3, 1, 2], []], [undefined, false, [9, 8], {"0": 3, "2": 2, "length": 3}, []], [1, false, [3, 1, 2], []]],
  ["sort", "(a,b)=>a-b", [[1, 2, 3], true, [9, 8], [1, 2, 3], []], [{"0": 2, "1": 3, "length": 3}, true, [9, 8], {"0": 2, "1": 3, "length": 3}, []], [[1, 2, 3], true, [1, 2, 3], []]],
  ["reverse", "", [[2, 1, 3], true, [9, 8], [2, 1, 3], []], [{"0": 2, "2": 3, "length": 3}, true, [9, 8], {"0": 2, "2": 3, "length": 3}, []], [[2, 1, 3], true, [2, 1, 3], []]],
  ["toSorted", "(a,b)=>a-b", [[1, 2, 3], false, [9, 8], [3, 1, 2], []], [[2, 3, undefined], false, [9, 8], {"0": 3, "2": 2, "length": 3}, []], [[1, 2, 3], false, [3, 1, 2], []]],
  ["toReversed", "", [[2, 1, 3], false, [9, 8], [3, 1, 2], []], [[2, undefined, 3], false, [9, 8], {"0": 3, "2": 2, "length": 3}, []], [[2, 1, 3], false, [3, 1, 2], []]],
  ["toSpliced", "1,1,7", [[3, 7, 2], false, [9, 8], [3, 1, 2], []], [[3, 7, 2], false, [9, 8], {"0": 3, "2": 2, "length": 3}, []], [[3, 7, 2], false, [3, 1, 2], []]],
  ["with", "1,9", [[3, 9, 2], false, [9, 8], [3, 1, 2], []], [[3, 9, 2], false, [9, 8], {"0": 3, "2": 2, "length": 3}, []], [[3, 9, 2], false, [3, 1, 2], []]],
  ["push", "7", [4, false, [9, 8], [3, 1, 2, 7], []], [4, false, [9, 8], {"0": 3, "2": 2, "3": 7, "length": 4}, []], [4, false, [3, 1, 2, 7], []]],
  ["pop", "", [2, false, [9, 8], [3, 1], []], [2, false, [9, 8], {"0": 3, "length": 2}, []], [2, false, [3, 1], []]],
  ["shift", "", [3, false, [9, 8], [1, 2], []], [3, false, [9, 8], {"1": 2, "length": 2}, []], [3, false, [1, 2], []]],
  ["unshift", "7", [4, false, [9, 8], [7, 3, 1, 2], []], [4, false, [9, 8], {"0": 7, "1": 3, "3": 2, "length": 4}, []], [4, false, [7, 3, 1, 2], []]]
] as const;

describe.each([
  ["array", "[3,1,2]"],
  ["array-like object", "{0:3,2:2,length:3}"]
])("borrowed Array methods on %s receivers", (_kind, receiver) => {
  it.each(methods)("%s uses the call receiver", async (method, args, arrayExpected, arrayLikeExpected) => {
    const source = `const a=[9,8];const b=${receiver};const seen=[];
      const result=a.${method}.call(b${args ? `,${args}` : ""});
      return [result,result===b,a,b,seen];`;
    const expected = _kind === "array" ? arrayExpected : arrayLikeExpected;
    expect(await run(source)).toMatchObject({ ok: true, returnValue: expected });
  });
});

describe.each(["undefined", "null"])("Array methods with %s receivers", receiver => {
  // The guard is shared; sort methods validate their comparator before reaching it.
  it.each(methods.filter(([method]) => ["map", "reduce", "push", "sort", "toSorted"].includes(method)))("%s rejects the receiver", async (method, args) => {
    const source = `const a=[9,8];const b=${receiver};const seen=[];
      try { a.${method}.call(b${args ? `,${args}` : ""});return ['accepted',a]; }
      catch(error){return [error.name,a];}`;
    const expected = ["TypeError", [9, 8]];
    expect(await run(source)).toMatchObject({ ok: true, returnValue: expected });
  });
});

describe("Array method direct-call controls", () => {
  it.each(methods)("%s preserves direct calls", async (method, args, ignoredArray, ignoredArrayLike, expected) => {
    const source = `const b=[3,1,2];const seen=[];const result=b.${method}(${args});
      return [result,result===b,b,seen];`;
    expect(await run(source)).toMatchObject({ ok: true, returnValue: expected });
  });
});

describe("Array receiver property and invocation semantics", () => {
  it.each([
    ["const a=[9];const b=[1,2];return [a.slice.apply(b,[1]),a.map.bind(b)(x=>x*2),a,b]", [[2], [2, 4], [9], [1, 2]]],
    ["const a=[9];const method=a.push;try{method(1)}catch(error){return [error.name,a]}", ["TypeError", [9]]],
    ["const a=[9];const b=[1,2];const context={sum:0};const values=a.map.call(b,function(x,i,receiver){this.sum+=x;return [receiver===b,i,x]},context);return [values,context.sum,a,b]", [[[true, 0, 1], [true, 1, 2]], 3, [9], [1, 2]]],
    ["const a=[9];const b=[1,2];b.push='shadow';const n=a.push.call(b,3);return [n,b[0],b[1],b[2],b.length,b.push,a]", [3, 1, 2, 3, 3, "shadow", [9]]],
    ["const a=[9];const b=[1,2];b.pop='shadow';const n=a.pop.call(b);return [n,b[0],b.length,b.pop,a]", [2, 1, 1, "shadow", [9]]],
    ["const b=Object.create({0:7,length:2});b[1]=3;return [].slice.call(b)", [7, 3]],
    ["const b={0:7,1:3,length:'2.9'};return [Array.from([].map.call(b,x=>x*2)),b.length]", [[14, 6], "2.9"]],
    ["const b={0:7,1:3,length:'2.9'};const result=[].pop.call(b);return [result,b]", [3, {"0": 7, "length": 1}]],
    ["const b={0:7,length:-2};return [].map.call(b,x=>x*2)", []],
    ["const seen=[];const b={0:7,length:{valueOf(){seen.push('length');return 1}}};const result=[].map.call(b,x=>{seen.push('callback');return x*2});return [result,seen]", [[14], ["length", "callback"]]],
    ["const b={0:7,length:1};Object.defineProperty(b,'length',{writable:false});try{[].push.call(b,3)}catch(error){return [error.name,b[0],b[1],b.length]}", ["TypeError", 7, 3, 1]],
    ["const b={0:7,1:3,length:2};Object.defineProperty(b,'1',{configurable:false});try{[].pop.call(b)}catch(error){return [error.name,b[0],b[1],b.length]}", ["TypeError", 7, 3, 2]],
    // eslint-disable-next-line no-sparse-arrays
    ["const b=[7,3,1];const start={valueOf(){b.length=1;return 0}};const result=b.slice(start);return [result,result.length,Object.keys(result),b]", [[7, , ,], 3, ["0"], [7]]],
    ["const b=[7,3,1];const start={valueOf(){b.length=1;return 1}};return [b.toSpliced(start,1,9),b]", [[7, 9, undefined], [7]]],
    ["const b={0:7,1:3,length:2};return [[].toSpliced.call(b),[].toSpliced.call(b,1),[].toSpliced.call(b,1,undefined,9)]", [[7, 3], [7], [7, 9, 3]]],
    ["function b(x,y){}b[0]=7;b[1]=3;return [].map.call(b,x=>x*2)", [14, 6]],
    ["function b(x,y){}b[0]=7;b[1]=3;return [].reduce.call(b,(sum,x,i,receiver)=>sum+x+(receiver===b?1:0),0)", 12],
    ["function b(x,y){}b[0]=7;b[1]=3;try{[].pop.call(b)}catch(error){return [error.name,Object.hasOwn(b,1),b.length]}", ["TypeError", false, 2]],
    ["return [].map.call(new Float32Array([1,2]),x=>x*2)", [2, 4]],
    ["const b={0:7,1:3,length:2};return [].reduce.call(b,(sum,x,i,receiver)=>sum+x+(receiver===b?1:0),0)", 12]
  ])("matches native behavior: %s", async (source, expected) => {
    expect(await run(source)).toMatchObject({ ok: true, returnValue: expected });
  });
});

describe("array-like result admission", () => {
  it.each([
    ["array", "['x'.repeat(2000),'y'.repeat(2000)]"],
    ["record", "{0:'x'.repeat(2000),1:'y'.repeat(2000),length:2}"]
  ])("retains the %s receiver after its guest binding is cleared", async (_kind, initial) => {
    const source = `let value=${initial};return [].map.call(value,x=>{value=null;const temporary='z'.repeat(2000);return 1})`;
    await expect(run(source, { budget: new Budget({ dataSize: 7000 }) })).rejects.toMatchObject({ code: "budgetExceeded", budget: "dataSize" });
    expect(await run(source, { budget: new Budget({ dataSize: 10000 }) })).toMatchObject({ ok: true, returnValue: [1, 1] });
  });

  it.each([false, true])("releases its retained receiver after callback failure=%s", async fail => {
    const budget = new Budget();
    const receiver = { 0: 7, length: 1 };
    const observed: boolean[] = [];
    const execution = callArrayMethod(receiver, "map", [createSandboxClosure({ call: () => 1 })], {
      budget,
      callClosure: async () => {
        observed.push([...budget.retainedValues()].includes(receiver));
        if (fail) throw new Error("callback failed");
        return 1;
      }
    });
    if (fail) await expect(execution).rejects.toThrow("callback failed");
    else expect(await execution).toEqual([1]);
    expect(observed).toEqual([true]);
    expect([...budget.retainedValues()]).toEqual([]);
  });

  it.each(["indexOf", "lastIndexOf", "reverse"] as const)("%s charges missing-property probes", async method => {
    const options = { budget: new Budget({ maxSteps: 2 }), hasProperty: () => false, callClosure: async () => undefined };
    await expect(callArrayMethod({ length: 20 }, method, [7], options)).rejects.toMatchObject({ code: "budgetExceeded", budget: "steps" });
  });

  it.each(["slice", "toSorted", "toReversed", "toSpliced", "with"] as const)("%s checks capacity before reading elements", async method => {
    const reads: number[] = [];
    const receiver = { length: 2, get 0() { reads.push(0); return 7; }, get 1() { reads.push(1); return 3; } };
    const options = { budget: new Budget({ arrayLength: 1 }), callClosure: async () => undefined };
    await expect(callArrayMethod(receiver, method, method === "with" ? [0, 9] : [], options)).rejects.toMatchObject({ code: "budgetExceeded", budget: "arrayLength" });
    expect(reads).toEqual([]);
  });

  it("toSpliced does not read removed elements or allocate the original length", async () => {
    const reads: number[] = [];
    const receiver = { length: 3, get 0() { reads.push(0); return 7; }, get 1() { reads.push(1); return 3; }, get 2() { reads.push(2); return 1; } };
    const options = { budget: new Budget({ arrayLength: 1 }), callClosure: async () => undefined };
    expect(await callArrayMethod(receiver, "toSpliced", [1, 2], options)).toEqual([7]);
    expect(reads).toEqual([0]);
  });

  it("toReversed reads elements in reverse order", async () => {
    const reads: number[] = [];
    const receiver = { length: 2, get 0() { reads.push(0); return 7; }, get 1() { reads.push(1); return 3; } };
    const options = { budget: new Budget(), callClosure: async () => undefined };
    expect(await callArrayMethod(receiver, "toReversed", [], options)).toEqual([3, 7]);
    expect(reads).toEqual([1, 0]);
  });
});
