import {expect,it} from "vitest";
import {run} from "../run.js";
import {dump} from "../dump.js";
import {Budget} from "./budget.js";
import {invokeBuiltinClosure} from "./builtin-call.js";
import {callGeneratorMethod} from "./methods/generator.js";
import {getSandboxDataProperty} from "./object-model.js";
import {functionRealms,intrinsicRealmContexts} from "./function-realm.js";
import {isSandboxClosure,isSandboxGenerator,isSandboxPromise} from "./values.js";

it.each([
  {name:"eval",target:"eval",body:"this.marker"},
  {name:"bound eval",target:"eval.bind(null)",body:"this.marker"},
  {name:"proxy eval",target:"new Proxy(eval,{})",body:"this.marker"},
  {name:"Function",target:"Function",body:"return this.marker"},
  {name:"AsyncFunction",target:"(async function(){}).constructor",body:"return this.marker"},
  {name:"GeneratorFunction",target:"(function*(){}).constructor",body:"return this.marker"},
  {name:"AsyncGeneratorFunction",target:"(async function*(){}).constructor",body:"return this.marker"}
])("keeps intrinsic services for an exported tail call to $name",async({target,body})=>{
  const source=`globalThis.marker=7;const target=${target};return function(){return target(${JSON.stringify(body)})}`;
  const original=await run(source);
  expect(original.ok).toBe(true);
  const restored=await run(source,{snapshot:JSON.parse(await dump(original))});
  expect(restored.ok).toBe(true);
  for(const result of [original,restored]){
    const fn=result.returnValue;
    if(!isSandboxClosure(fn))throw new Error("Expected exported function");
    for(const invoke of [()=>fn.call([]),()=>invokeBuiltinClosure(fn,[],new Budget(),undefined,undefined)]){
      let value=await invoke();
      if(isSandboxClosure(value))value=await value.call([]);
      if(isSandboxPromise(value))value=await value.promise;
      if(isSandboxGenerator(value)){
        const budget=new Budget();
        value=await callGeneratorMethod(value,"next",undefined,budget,undefined,value.async===true);
        if(isSandboxPromise(value))value=await value.promise;
        value=getSandboxDataProperty(value,"value",budget);
      }
      expect(value).toBe(7);
    }
  }
});

it("uses the tail intrinsic's realm with the external caller's budget",async()=>{
  const owner=await run('globalThis.marker=7;return eval');
  const caller=await run('globalThis.marker=99;return function(target,source){return target(source)}');
  if(!isSandboxClosure(owner.returnValue)||!isSandboxClosure(caller.returnValue))throw new Error("Expected functions");
  const fn=caller.returnValue;
  const execution=intrinsicRealmContexts.get(functionRealms.get(fn)!)!;
  expect(await fn.call([owner.returnValue,"this.marker"],{stack:[],thisValue:undefined})).toBe(7);
  await expect(fn.call([owner.returnValue,"Array(4)"],{stack:[],thisValue:undefined,
    execution:{...execution,budget:new Budget({arrayLength:3})}})).rejects.toMatchObject({code:"budgetExceeded",budget:"arrayLength"});
});
