import { beforeAll, expect, it } from "vitest";
import { run } from "../run.js";
import { dump } from "../dump.js";
import { deepCopyFromSandbox, isSandboxClosure, type SandboxClosure } from "./values.js";

// Recorded with Node.js v26.15.0. JS values retain match-array properties and undefined.
const iterators = [
  { expression: "[3].values()", values: [3] },
  { expression: "[3].keys()", values: [0] },
  { expression: "[3].entries()", values: [[0, 3]] },
  { expression: "new Uint8Array([3]).values()", values: [3] },
  { expression: "new Float32Array([3]).entries()", values: [[0, 3]] },
  { expression: "new Map([[1,3]]).entries()", values: [[1, 3]] },
  { expression: "new Set([3]).values()", values: [3] },
  { expression: '"😀"[Symbol.iterator]()', values: ["😀"] },
  ...['"a".matchAll(/a/g)', '/a/[Symbol.matchAll]("a")', '"a".matchAll("a")', '"a".matchAll({toString(){return "a"}})']
    .map(expression => ({ expression, values: [Object.assign(["a"], { index: 0, input: "a", groups: undefined })] })),
  { expression: '"a".matchAll()', values: [
    Object.assign([""], { index: 0, input: "a", groups: undefined }),
    Object.assign([""], { index: 1, input: "a", groups: undefined })
  ] },
  ...["g", ""].map(flags => ({
    expression: `RegExp.prototype[Symbol.matchAll].call({flags:"${flags}",lastIndex:0,constructor:{[Symbol.species]:function(){let calls=0;return {exec(){return calls++===0?{0:"a",length:1}:null}}}}},"a")`,
    values: [{ 0: "a", length: 1 }]
  }))
];

let getter: SandboxClosure;
let reader: SandboxClosure;
beforeAll(async () => {
  // Both observers remain in separate realms; neither mutates its realm or the observed value.
  const getPrototype = (await run("return Object.getPrototypeOf")).returnValue;
  const readMarker = (await run("return value=>value.marker")).returnValue;
  if (!isSandboxClosure(getPrototype) || !isSandboxClosure(readMarker)) throw new Error("Expected SDK observers");
  getter = getPrototype;
  reader = readMarker;
});

it.each(iterators)(
  "retains iterator result realms through exhaustion: $expression", async ({ expression, values }) => {
    const source = `const iterator=${expression};return [()=>iterator.next(),Object.prototype,()=>{Object.prototype.marker=9}]`;
    const exported = (await run(source)).returnValue;
    if (!Array.isArray(exported) || !isSandboxClosure(exported[0]) || !isSandboxClosure(exported[2])) throw new Error("Expected SDK exports");
    const context = { stack: [], thisValue: undefined };
    const results = [];
    for (let step = 0; step < 3; step++) {
      const result = await exported[0].call([], context);
      expect(await getter.call([result], context) === exported[1]).toBe(true);
      expect(deepCopyFromSandbox(result)).toEqual({ value: values[step], done: step >= values.length });
      results.push(result);
    }
    await exported[2].call([], context);
    for (const result of results) {
      expect(await reader.call([result], context)).toBe(9);
      expect(() => deepCopyFromSandbox(result)).toThrow();
    }
  }
);

it.each(iterators)("uses the borrowed next method realm: $expression", async ({ expression }) => {
  const exported = (await run(`return [(${expression}).next,Object.prototype]`)).returnValue;
  const receiver = (await run(`return ${expression}`)).returnValue;
  if (!Array.isArray(exported) || !isSandboxClosure(exported[0])) throw new Error("Expected SDK exports");
  for (let i = 0; i < 3; i++) {
    const result = await exported[0].call([], { stack: [], thisValue: receiver });
    expect(await getter.call([result], { stack: [], thisValue: undefined }) === exported[1]).toBe(true);
  }
});

it("preserves iterator result descriptors, freshness and payload identity", async () => {
  const source = `const value=Object.create(null);const iterators=[[value].values(),new Map([[1,value]]).values(),new Set([value]).values()];return iterators.map(iterator=>{const first=iterator.next();const end=iterator.next();const again=iterator.next();return [first.value===value,Object.getPrototypeOf(value)===null,first!==end,end!==again,Reflect.ownKeys(first),Object.getOwnPropertyDescriptors(first),Object.getOwnPropertyDescriptors(end)]})`;
  const expected = [true, true, true, true, ["value", "done"], {
    value: { value: Object.create(null), writable: true, enumerable: true, configurable: true },
    done: { value: false, writable: true, enumerable: true, configurable: true }
  }, {
    value: { value: undefined, writable: true, enumerable: true, configurable: true },
    done: { value: true, writable: true, enumerable: true, configurable: true }
  }];
  expect(deepCopyFromSandbox((await run(source)).returnValue)).toEqual([expected, expected, expected]);
});

it.each([{ flags: "g", calls: 2 }, { flags: "", calls: 1 }])("preserves custom RegExp exec result identity with flags $flags", async ({ flags, calls }) => {
  const source = `const value=Object.assign(Object.create(null),{0:"a",length:1});let calls=0;const iterator=RegExp.prototype[Symbol.matchAll].call({flags:"${flags}",lastIndex:0,constructor:{[Symbol.species]:function(){return {exec(){return calls++===0?value:null}}}}},"a");const first=iterator.next();const end=iterator.next();const again=iterator.next();return [first.value===value,Object.getPrototypeOf(value)===null,first.done,end.done,again.done,end!==again,calls,Reflect.ownKeys(first)]`;
  expect(deepCopyFromSandbox((await run(source)).returnValue)).toEqual([true, true, false, true, true, true, calls, ["value", "done"]]);
});

it.each(iterators)("preserves result realms through public replay: $expression", async ({ expression }) => {
  const source = `const iterator=${expression};await 0;return [[iterator.next(),iterator.next(),iterator.next()],Object.prototype]`;
  const original = await run(source);
  const replayed = await run(source, { snapshot: JSON.parse(await dump(original)) });
  for (const execution of [original, replayed]) {
    expect(execution.ok).toBe(true);
    const exported = execution.returnValue;
    if (!Array.isArray(exported) || !Array.isArray(exported[0])) throw new Error("Expected exported results");
    for (const result of exported[0]) {
      expect(await getter.call([result], { stack: [], thisValue: undefined }) === exported[1]).toBe(true);
    }
  }
});
