import {expect, it} from "vitest";
import {dump, run} from "../index.js";
import {parse} from "../parse.js";
import {Budget} from "./budget.js";
import {createBuiltinBindings} from "./globals.js";
import {interpret} from "./interpreter.js";
import {releaseObjectPrototype} from "./object-model.js";
import {cloneSandboxValue, isSandboxClosure, measureSandboxData} from "./values.js";
import {accessorClosure, restrictedArgumentsAccessors} from "./accessors.js";
import {Scope} from "./scope.js";
import {createSandboxArguments} from "./arguments.js";
import {serialize} from "../snapshot/serialize.js";
import {restore} from "../snapshot/restore.js";
import {invokeBuiltinClosure} from "./builtin-call.js";

it.each([
  '(function(){"use strict";return arguments})(7)',
  '(function*(x){"use strict";yield arguments})(7).next().value',
  'await (async function(){"use strict";return arguments})(7)',
  'Function("x=7", "return arguments")()',
  '(await (async function*(){yield arguments})(7).next()).value',
  '(new class {method(){return arguments}}).method(7)',
  '(function(){const args=arguments;delete args[Symbol.iterator];delete args.length;args.length=1;Object.setPrototypeOf(args,null);Object.freeze(args);return args})(7)'
])("keeps restricted arguments accessors in their defining realm: %s", async expression => {
  const source = `const args=${expression};await 0;return [args,
    Object.getOwnPropertyDescriptor(Function.prototype,'caller').get,TypeError.prototype];`;
  const pending = run(source);
  const saved = JSON.parse(await dump(pending));
  const owner = await pending;
  const budget = new Budget();
  const bindings = createBuiltinBindings({budget});
  try {
    const reader = (await interpret(parse(`return (args,restricted,errorPrototype)=>{
      const descriptor=Object.getOwnPropertyDescriptor(args,'callee');
      let correctError=false;try{descriptor.get()}catch(e){correctError=Object.getPrototypeOf(e)===errorPrototype}
      let readError=false,writeError=false;
      try{args.callee}catch(e){readError=Object.getPrototypeOf(e)===errorPrototype}
      try{args.callee=0}catch(e){writeError=Object.getPrototypeOf(e)===errorPrototype}
      return [descriptor.get===restricted,descriptor.set===restricted,correctError,readError,writeError,
        Object.prototype.toString.call(args),descriptor.configurable,descriptor.enumerable];
    };`), {budget,bindings})).returnValue;
    if (!isSandboxClosure(reader)) throw new Error("Missing reader");
    for (const result of [owner, await run(source,{snapshot:saved}), await run(source,{snapshot:saved})]) {
      if (!Array.isArray(result.returnValue)) throw new Error("Missing owner exports");
      expect(await reader.call(result.returnValue)).toEqual([true,true,true,true,true,"[object Arguments]",false,false]);
    }
  } finally { releaseObjectPrototype(budget); }
});

it("keeps the creating realm's restricted accessor when cloning arguments", async () => {
  const result = await run(`const args=(function(){return arguments})(7);
    return [args,Object.getOwnPropertyDescriptor(Function.prototype,'caller').get];`);
  if (!Array.isArray(result.returnValue)) throw new Error("Missing arguments");
  const [args, restricted] = result.returnValue;
  const cloned = cloneSandboxValue(args) as object;
  const descriptor = Object.getOwnPropertyDescriptor(cloned, "callee")!;
  expect(accessorClosure(descriptor.get)).toBe(restricted);
  expect(accessorClosure(descriptor.set)).toBe(restricted);
  expect(Object.getOwnPropertyNames(cloned)).toEqual(["0", "length", "callee"]);
  expect(Object.hasOwn(cloned, Symbol.iterator)).toBe(true);
});

it("creates realm accessors when an escaped factory is invoked after its run closes", async () => {
  const result = await run(`return [function(){return arguments},
    Object.getOwnPropertyDescriptor(Function.prototype,'caller').get];`);
  if (!Array.isArray(result.returnValue) || !isSandboxClosure(result.returnValue[0])) throw new Error("Missing factory");
  const args = await result.returnValue[0].call([7]);
  expect(accessorClosure(Object.getOwnPropertyDescriptor(args, "callee")!.get)).toBe(result.returnValue[1]);
});

it("keeps an escaped factory's accessor when its old budget initializes another realm", async () => {
  const budget = new Budget();
  const bindings = createBuiltinBindings({budget});
  const restricted = restrictedArgumentsAccessors.get(budget.realm);
  const result = await interpret(parse("return function(){return arguments}"), {budget,bindings});
  if (!isSandboxClosure(result.returnValue)) throw new Error("Missing factory");
  releaseObjectPrototype(budget);
  createBuiltinBindings({budget});
  try {
    const args = await result.returnValue.call([7]);
    expect(accessorClosure(Object.getOwnPropertyDescriptor(args, "callee")!.get)).toBe(restricted);
  } finally {releaseObjectPrototype(budget);}
});

it.each(["function(){return arguments}", "class {constructor(){return arguments}}"])(
  "keeps the defining accessor when constructing an escaped %s after budget reuse", async expression => {
    const budget = new Budget();
    const bindings = createBuiltinBindings({budget});
    const restricted = restrictedArgumentsAccessors.get(budget.realm);
    const result = await interpret(parse(`return ${expression}`), {budget,bindings});
    if (!isSandboxClosure(result.returnValue) || result.returnValue.construct === undefined) throw new Error("Missing constructor");
    releaseObjectPrototype(budget);
    createBuiltinBindings({budget});
    try {
      const args = await invokeBuiltinClosure(result.returnValue,[7],budget,undefined,undefined,true);
      expect(accessorClosure(Object.getOwnPropertyDescriptor(args, "callee")!.get)).toBe(restricted);
    } finally {releaseObjectPrototype(budget);}
  }
);

it.each([true,false])("hydrates legacy arguments before their realm intrinsic with original length order %s", lengthBeforeCallee => {
  const budget = new Budget();
  createBuiltinBindings({budget});
  const args = createSandboxArguments([7]);
  if (!lengthBeforeCallee) {delete args.length;args.length=1;}
  Object.freeze(args);
  const snapshot = serialize({source:"return 0",currentAstNodeId:1,
    scopeChain:[{id:"module",bindings:{args,restricted:restrictedArgumentsAccessors.get(budget.realm)!}}],
    callStack:[],pendingPromises:[],moduleBindings:{}});
  releaseObjectPrototype(budget);
  const restoredBudget = new Budget();
  try {
    const result = restore(JSON.parse(JSON.stringify(snapshot)), {source:"return 0",budget:restoredBudget});
    const restored = result.currentScope.lookup("args").value as object;
    expect(accessorClosure(Object.getOwnPropertyDescriptor(restored,"callee")!.get)).toBe(result.currentScope.lookup("restricted").value);
    expect(Object.getOwnPropertyNames(restored)).toEqual(Object.getOwnPropertyNames(args));
    expect(Object.isFrozen(restored)).toBe(true);
  } finally {releaseObjectPrototype(restoredBudget);}
});

it("exports native restricted accessors and imports them into the destination realm", async () => {
  expect(await run(`const args=(function(){return arguments})(7);const copied=echo(args);
    const own=Object.getOwnPropertyDescriptor(Function.prototype,'caller').get;
    const descriptor=Object.getOwnPropertyDescriptor(copied,'callee');
    return [descriptor.get===own,descriptor.set===own,copied[0]];`, {bindings: {echo: (args: object) => {
      expect(Object.prototype.toString.call(args)).toBe("[object Arguments]");
      expect(() => Reflect.get(args,"callee")).toThrow(TypeError);
      return args;
    }}})).toMatchObject({ok: true, returnValue: [true,true,7]});
});

it("charges deferred restricted accessors identically before and after materialization", () => {
  const budget = new Budget();
  createBuiltinBindings({budget});
  try {
    const restricted = restrictedArgumentsAccessors.get(budget.realm)!;
    const scope = new Scope();
    scope.declareDeferredArguments("arguments", "let", ["value"], undefined, restricted);
    const roots = scope.retainedDataRoots();
    const size = measureSandboxData(roots);
    scope.lookup("arguments");
    expect(measureSandboxData(roots)).toBe(size);
    expect(measureSandboxData([restricted,...roots])).toBe(size);
  } finally {releaseObjectPrototype(budget);}
});

it("restores the legacy restricted-callee marker as a realm accessor", async () => {
  const source = `const args=(function(){return arguments})(7);await 0;
    return Object.getOwnPropertyDescriptor(args,'callee').get===Object.getOwnPropertyDescriptor(Function.prototype,'caller').get;`;
  const pending = run(source);
  const snapshot = JSON.parse(await dump(pending));
  expect(await pending).toMatchObject({ok:true,returnValue:true});
  const args = Object.values(snapshot.heap).find((node:any)=>node.kind==='guest-arguments') as any;
  const callee = args.state.properties.properties.find(([name]:[string])=>name==='callee');
  callee[1]={kind:'data',value:{kind:'undefined'},writable:false,enumerable:false,configurable:false};
  expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:true});
});

it("rejects replacing a restricted arguments accessor with another intrinsic", async () => {
  const source = `const args=(function(){return arguments})();await 0;return args.length;`;
  const pending = run(source);
  const snapshot = JSON.parse(await dump(pending));
  expect(await pending).toMatchObject({ok:true,returnValue:0});
  const args = Object.values(snapshot.heap).find((node:any)=>node.kind==='guest-arguments') as any;
  const callee = args.state.properties.properties.find(([name]:[string])=>name==='callee')[1];
  const iterator = Object.entries(snapshot.heap).find(([,node]:[string,any])=>node.kind==='intrinsic'&&node.id==='["Array","prototype","values"]');
  expect(iterator).toBeDefined();
  callee.get=callee.set={kind:'ref',id:Number(iterator![0])};
  await expect(run(source,{snapshot})).rejects.toMatchObject({name:'SnapshotValidationError'});
});
