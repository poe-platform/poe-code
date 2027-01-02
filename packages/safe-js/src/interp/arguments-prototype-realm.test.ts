import {expect, it} from "vitest";
import {dump, run} from "../index.js";
import {parse} from "../parse.js";
import {Budget} from "./budget.js";
import {createBuiltinBindings} from "./globals.js";
import {interpret} from "./interpreter.js";
import {getSandboxPrototype, releaseObjectPrototype} from "./object-model.js";
import {cloneSandboxValue, deepCopyFromSandbox, isSandboxClosure} from "./values.js";
import {serialize} from "../snapshot/serialize.js";
import {restore} from "../snapshot/restore.js";
import {invokeBuiltinClosure} from "./builtin-call.js";

it.each([
  'Function("value", "return arguments")(7)',
  '(function(){"use strict";return arguments})(7)',
  'Function("value=7", "return arguments")(7)',
  '(function*(){yield arguments})(7).next().value',
  'await (async function(){return arguments})(7)',
  '(await (async function*(){yield arguments})(7).next()).value',
  '(new class {method(){return arguments}}).method(7)',
  'new class {constructor(value){return arguments}}(7)'
])("keeps arguments' creation prototype across realms and checkpoints: %s", async expression => {
  const source = `const args=${expression};await 0;return [args,Object.prototype];`;
  const pending = run(source);
  const saved = JSON.parse(await dump(pending));
  const owner = await pending;
  const budget = new Budget();
  const bindings = createBuiltinBindings({budget});
  try {
    const reader = (await interpret(parse(`return (args,expected)=>[
      Object.getPrototypeOf(args)===expected,Object.getPrototypeOf(args)===Object.prototype,args[0]
    ];`), {budget,bindings})).returnValue;
    if (!isSandboxClosure(reader)) throw new Error("Missing reader");
    for (const result of [owner,await run(source,{snapshot:saved}),await run(source,{snapshot:saved})]) {
      if (!Array.isArray(result.returnValue)) throw new Error("Missing owner exports");
      expect(await reader.call(result.returnValue)).toEqual([true,false,7]);
      const [args,prototype] = result.returnValue;
      const copied = cloneSandboxValue(args);
      expect(await reader.call([copied,prototype])).toEqual([true,false,7]);
      expect(Array.from(deepCopyFromSandbox(copied, {wrapClosure: closure => (...args: number[]) => closure.call(args)}) as Iterable<number>)).toEqual([7]);
    }
  } finally {releaseObjectPrototype(budget);}
});

it("preserves arguments' creation prototype when cloning sandbox data", async () => {
  const result = await run("return [(function(){return arguments})(7),Object.prototype]");
  if (!Array.isArray(result.returnValue)) throw new Error("Missing arguments");
  expect(getSandboxPrototype(cloneSandboxValue(result.returnValue[0]) as object)).toBe(result.returnValue[1]);
});

it("keeps an escaped factory's prototype after its run closes", async () => {
  const result = await run("return [function(){return arguments},Object.prototype]");
  if (!Array.isArray(result.returnValue) || !isSandboxClosure(result.returnValue[0])) throw new Error("Missing factory");
  const args = await result.returnValue[0].call([7]);
  expect(getSandboxPrototype(args as object)).toBe(result.returnValue[1]);
});

it.each(["function(){return arguments}","class {constructor(){return arguments}}"])(
  "keeps arguments' defining prototype when constructing escaped %s after budget reuse", async expression => {
    const budget = new Budget();
    const bindings = createBuiltinBindings({budget});
    const result = await interpret(parse(`return [${expression},Object.prototype]`), {budget,bindings});
    if (!Array.isArray(result.returnValue) || !isSandboxClosure(result.returnValue[0])) throw new Error("Missing constructor");
    const [factory,prototype] = result.returnValue;
    releaseObjectPrototype(budget);
    createBuiltinBindings({budget});
    try {
      const args = await invokeBuiltinClosure(factory,[7],budget,undefined,undefined,true);
      expect(getSandboxPrototype(args as object)).toBe(prototype);
    } finally {releaseObjectPrototype(budget);}
  }
);

it.each([
  "Object.setPrototypeOf(args,{extra:1})",
  "Object.prototype.extra=1"
])("keeps changed argument prototype graphs out of data copies: %s", async change => {
  const result = await run(`const args=(function(){return arguments})(7);${change};return args`);
  expect(() => cloneSandboxValue(result.returnValue)).toThrow("Guest prototype links");
  expect(() => deepCopyFromSandbox(result.returnValue)).toThrow("Guest prototype links");
});

it("rejects custom arguments accessors after restore without invoking them", async () => {
  const source = `const args=(function(){return arguments})(7);let reads=0;
    Object.defineProperty(args,'extra',{get(){reads++;return 1}});await 0;return [args,()=>reads];`;
  const pending = run(source);
  const snapshot = JSON.parse(await dump(pending));
  for (const result of [await pending,await run(source,{snapshot})]) {
    if (!Array.isArray(result.returnValue) || !isSandboxClosure(result.returnValue[1])) throw new Error("Missing exports");
    const [args,read] = result.returnValue;
    expect(() => cloneSandboxValue(args)).toThrow("Cannot copy arguments accessor");
    expect(() => deepCopyFromSandbox(args)).toThrow("Cannot copy arguments accessor");
    expect(await read.call([])).toBe(0);
  }
});


it.each(['(function(){return arguments})(7)', 'Function("value", "return arguments")(7)'])(
  "preserves separate argument prototype identities in one restored heap: %s", async expression => {
  const source = `return [${expression},Object.prototype]`;
  const first = await run(source);
  const second = await run(source);
  if (!Array.isArray(first.returnValue) || !Array.isArray(second.returnValue)) throw new Error("Missing arguments");
  const saved = serialize({source,currentAstNodeId:1,
    scopeChain:[{id:"exports",bindings:{first:first.returnValue,second:second.returnValue}}],
    callStack:[],pendingPromises:[],moduleBindings:{}});
  const budget = new Budget();
  try {
    const restored = restore(JSON.parse(JSON.stringify(saved)),{source,budget});
    const left = restored.currentScope.lookup("first").value;
    const right = restored.currentScope.lookup("second").value;
    if (!Array.isArray(left) || !Array.isArray(right)) throw new Error("Missing exports");
    expect(left[1]).not.toBe(right[1]);
    for (const [args,prototype] of [left,right]) {
      expect(getSandboxPrototype(args as object)).toBe(prototype);
      expect(getSandboxPrototype(cloneSandboxValue(args) as object)).toBe(prototype);
    }
  } finally {releaseObjectPrototype(budget);}
});
