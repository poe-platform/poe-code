import {expect,it} from "vitest";
import {Budget} from "./budget.js";
import {createPendingPromiseCapability,createPromiseGlobals,getPromiseMember} from "./promise.js";
import {promiseStates} from "./promise-state.js";
import {createSandboxClosure,createSandboxPromise,getPromiseProperties,isSandboxClosure} from "./values.js";

it("does not reject a species promise when its custom resolver throws",async()=>{
  const budget=new Budget();
  createPromiseGlobals({budget});
  const capability=createPendingPromiseCapability(budget);
  const constructor=createSandboxClosure({sandbox:true,call:()=>undefined,construct:([executor])=>{
    if(!isSandboxClosure(executor))throw new Error("Missing executor");
    executor.call([createSandboxClosure({sandbox:true,call:()=>{throw 7;}}),capability.reject]);
    return capability.promise;
  }});
  const source=createSandboxPromise(Promise.resolve(1));
  Object.defineProperty(getPromiseProperties(source),"constructor",{value:{[Symbol.species]:constructor}});
  const then=getPromiseMember("then",budget);
  if(!isSandboxClosure(then))throw new Error("Missing then");
  expect(await then.call([],{stack:[],thisValue:source})).toBe(capability.promise);
  await new Promise<void>(resolve=>setImmediate(resolve));
  expect(promiseStates.get(capability.promise)).toEqual({status:"pending"});
});
