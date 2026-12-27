import { expect, it } from "vitest";
import { dump, run } from "../index.js";
import { isSandboxClosure, isSandboxPromise } from "./values.js";
import { serialize } from "../snapshot/serialize.js";
import { restore } from "../snapshot/restore.js";

const kinds = [
  {declaration: "function() { return this; }", result: "await result"},
  {declaration: "async function() { return this; }", result: "await result"},
  {declaration: "function*() { yield this; }", result: "result.next().value"},
  {declaration: "async function*() { yield this; }", result: "(await result.next()).value"}
];
const primitives = [
  {value: "true", constructor: "Boolean"},
  {value: "7", constructor: "Number"},
  {value: '"text"', constructor: "String"},
  {value: "7n", constructor: "BigInt"},
  {value: 'Symbol("key")', constructor: "Symbol"}
];

it.each(kinds.flatMap(kind => primitives.map(primitive => ({...kind, ...primitive}))))(
  "boxes $value in the callee realm for $declaration", async ({declaration, result, value, constructor}) => {
    const ownerSource = `return [Function(${JSON.stringify(`return ${declaration}`)})(), ${constructor}.prototype];`;
    const original = await run(ownerSource);
    const restored = await run(ownerSource, {snapshot: JSON.parse(await dump(original))});
    const caller = (await run(`return async (fn, prototype) => {
      const value = ${value}, result = fn.call(value), box = ${result};
      return [Object.getPrototypeOf(box) === prototype, box.valueOf() === value];
    };`)).returnValue;
    if (!isSandboxClosure(caller)) throw new Error("Missing caller");
    for (const owner of [original, restored]) {
      if (!Array.isArray(owner.returnValue)) throw new Error("Missing owner exports");
      const pending = await caller.call(owner.returnValue, {stack: [], thisValue: undefined});
      if (!isSandboxPromise(pending)) throw new Error("Missing async result");
      expect(await pending.promise).toEqual([true, true]);
    }
  }
);

it("leaves object receivers unchanged and uses the callee global for nullish receivers", async () => {
  const owner = (await run('return [Function("return this"), globalThis];')).returnValue;
  const caller = (await run(`return (fn, global) => {
    const object = {}; return [fn.call(object) === object, fn.call(null) === global, fn.call(undefined) === global];
  };`)).returnValue;
  if (!Array.isArray(owner) || !isSandboxClosure(caller)) throw new Error("Missing exports");
  expect(await caller.call(owner, {stack: [], thisValue: undefined})).toEqual([true, true, true]);
});

it("does not box strict function receivers", async () => {
  const owner = (await run('return Function("\\\"use strict\\\";return this");')).returnValue;
  const caller = (await run(`return fn => [true, 7, "text", 7n, Symbol(), null, undefined]
    .map(value => fn.call(value) === value);`)).returnValue;
  if (!isSandboxClosure(owner) || !isSandboxClosure(caller)) throw new Error("Missing functions");
  expect(await caller.call([owner], {stack: [], thisValue: undefined})).toEqual(Array(7).fill(true));
});

it.each(primitives)("retains the $constructor prototype of this in a suspended generator", async ({value, constructor}) => {
  const source = `const iterator = Function("return function*() { yield; return this; }")().call(${value});
    iterator.next(); return [iterator, ${constructor}.prototype];`;
  const original = (await run(source)).returnValue;
  const saved = serialize({source, currentAstNodeId: 1, scopeChain: [{id: "exports", bindings: {values: original}}],
    callStack: [], pendingPromises: [], moduleBindings: {}});
  const reader = (await run(`return (iterator, prototype) => {
    const result = iterator.next(); return [result.done, Object.getPrototypeOf(result.value) === prototype];
  };`)).returnValue;
  if (!isSandboxClosure(reader)) throw new Error("Missing reader");
  for (let cycle = 0; cycle < 2; cycle++) {
    const values = restore(JSON.parse(JSON.stringify(saved)), {source}).currentScope.lookup("values").value;
    if (!Array.isArray(values)) throw new Error("Missing restored generator");
    expect(await reader.call(values, {stack: [], thisValue: undefined})).toEqual([true, true]);
  }
});
