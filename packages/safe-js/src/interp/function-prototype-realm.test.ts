import { expect, it } from "vitest";
import { dump, run } from "../index.js";
import { isSandboxClosure } from "./values.js";

it.each(["function F() {}", "const F = function() {};", 'const F = Function("return 7");'])(
  "retains the defining Object prototype for %s", async declaration => {
    const source = `${declaration} return [F, Object.prototype];`;
    const original = await run(source);
    const saved = JSON.parse(await dump(original));
    const reader = (await run(`return (fn, prototype) => [Object.getPrototypeOf(fn.prototype) === prototype,
      fn.prototype.constructor === fn, Object.getPrototypeOf(new fn()) === fn.prototype];`)).returnValue;
    if (!isSandboxClosure(reader)) throw new Error("Missing reader");
    for (const owner of [original, await run(source, {snapshot: saved}), await run(source, {snapshot: saved})]) {
      if (!Array.isArray(owner.returnValue)) throw new Error("Missing owner exports");
      expect(await reader.call(owner.returnValue, {stack: [], thisValue: undefined})).toEqual([true, true, true]);
    }
  }
);

it.each(["null", "7", "({custom: true})"])("keeps function and instance prototype realms distinct with newTarget.prototype = %s", async replacement => {
  const owner = (await run(`return [Target => Reflect.construct(Function, ["return 7"], Target), Object.prototype];`)).returnValue;
  const target = (await run(`function Target() {} Target.prototype = ${replacement};
    return [Target, ${replacement === "({custom: true})" ? "Target.prototype" : "Function.prototype"}];`)).returnValue;
  const reader = (await run(`return (fn, functionPrototype, objectPrototype) => [
    Object.getPrototypeOf(fn) === functionPrototype,
    Object.getPrototypeOf(fn.prototype) === objectPrototype,
    Object.getPrototypeOf(Object.getPrototypeOf(new fn())) === objectPrototype
  ];`)).returnValue;
  if (!Array.isArray(owner) || !isSandboxClosure(owner[0]) || !Array.isArray(target) || !isSandboxClosure(reader))
    throw new Error("Missing realm exports");
  const fn = await owner[0].call([target[0]], {stack: [], thisValue: undefined});
  expect(await reader.call([fn, target[1], owner[1]], {stack: [], thisValue: undefined})).toEqual([true, true, true]);
});

it("preserves an explicitly replaced prototype parent across realms", async () => {
  const owner = (await run(`function F() {} const parent = {marker: 7};
    Object.setPrototypeOf(F.prototype, parent); return [F, parent];`)).returnValue;
  const reader = (await run(`return (fn, parent) => [Object.getPrototypeOf(fn.prototype) === parent, new fn().marker];`)).returnValue;
  if (!Array.isArray(owner) || !isSandboxClosure(reader)) throw new Error("Missing exports");
  expect(await reader.call(owner, {stack: [], thisValue: undefined})).toEqual([true, 7]);
});
