import {installIteratorHelpers, stepIteratorHelper} from "./iterator-helper-operations.js";
import {createIteratorHelperFrame, iteratorHelperMethods} from "../iterator-helper-frame.js";
import { type Budget } from "../budget.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import { invokeBuiltinClosure } from "../builtin-call.js";
import { createDataCheckpoint } from "../data-checkpoint.js";
import { type SandboxIterator } from "../iteration.js";
import { iteratorHelperStates, type IteratorHelperState } from "../iterator-helper.js";
import type { IteratorWrapperState } from "../iterator-wrapper.js";
import { registerBuiltinIdentities } from "../intrinsics.js";
import { createIntrinsicObject, materializeFunctionProperties, registerIntrinsicFunction, registerIntrinsicObject, setSandboxPrototype } from "../object-model.js";
import { retainValues } from "../resources.js";
import { createIteratorResult } from "../iterator-result.js";
import { installJointIteratorHelpers } from "./iterator-zip.js";
import { createSandboxClosure, isSandboxClosure, type SandboxCallContext, type SandboxClosure, type SandboxObject, type SandboxValue } from "../values.js";

export function installLazyIteratorHelpers(common: SandboxObject,realmBudget: Budget,constructor: SandboxClosure): void {
  const prototype: SandboxObject=createIntrinsicObject();
  setSandboxPrototype(prototype,common);
  Object.defineProperty(prototype,Symbol.toStringTag,{value:"Iterator Helper",configurable:true});
  for (const operation of ["next","return"] as const) {
    Object.defineProperty(prototype,operation,{writable:true,configurable:true,value:createSandboxClosure({
      guest:true,sandbox:true,name:operation,length:0,call:async (_args,context)=>{
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        context=callContext(context);
        const receiver=context?.thisValue;
        const state=receiver !== null && typeof receiver === "object" ? iteratorHelperStates.get(receiver) : undefined;
        if (state === undefined) throw new TypeError("Iterator helper method requires a branded receiver.");
        if (state.method !== "zip" && state.method !== "zipKeyed") return stepIteratorHelper(state,operation,budget,context);
        if (state.status === "executing") throw new TypeError("Iterator helper is already executing.");
        if (state.status === "done") return createIteratorResult(undefined,true,budget);
        state.status=operation === "return" && state.status === "start" ? "done" : "executing";
        try {
          const result=await jointOperation(state,operation,context);
          if (result.done) complete(state);
          else state.status="yield";
          return result;
        } catch(error) {complete(state);throw error}
      }
    })});
  }
  installIteratorHelpers(common,prototype,realmBudget,callContext);
  for(const operation of ["next","return"] as const) iteratorHelperMethods.set(prototype[operation] as SandboxClosure,operation);
  const concat=createSandboxClosure({guest:true,sandbox:true,name:"concat",length:0,call:async (items,context)=>{
    const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
    context=callContext(context);
    const frame=context.iteratorHelperFrame??createIteratorHelperFrame("concat",context.thisValue);
    if(frame.phase==="init"){
      const helper:SandboxObject=Object.create(null);
      iteratorHelperStates.set(helper,{method:"concat",status:"start",iterables:[],creator:concat,callback:undefined,remaining:0,index:0});
      setSandboxPrototype(helper,prototype,budget);
      frame.result=helper;frame.phase="concat-method";
    }
    const helper=frame.result as SandboxObject;
    const iterables=iteratorHelperStates.get(helper)!.iterables!;
    const release=retainValues(budget,()=>[helper,...items]);
    try {
      for (let index=iterables.length;index<items.length;index++) {
        const iterable=items[index];
        budget.visitNode();
        if (iterable === null || typeof iterable !== "object") throw new TypeError("Iterator.concat inputs must be objects.");
        const open=await context.getProperty!(iterable,Symbol.iterator);
        if (!isSandboxClosure(open)) throw new TypeError("Iterator.concat inputs must be iterable.");
        iterables.push({iterable,open});
        createDataCheckpoint(budget,context)(helper,0,true);
      }
      createDataCheckpoint(budget,context)(helper,0,true);
      return helper;
    } finally {release()}
  }});
  iteratorHelperMethods.set(concat,"concat");
  Object.defineProperty(materializeFunctionProperties(constructor),"concat",{value:concat,writable:true,configurable:true});
  const jointOperation=installJointIteratorHelpers(prototype,constructor,realmBudget,{callContext,adapter,step});
  registerBuiltinIdentities(realmBudget,{Iterator:constructor,"%IteratorPrototype%":common,"%IteratorHelperPrototype%":prototype});
  for (const method of ["zip", "zipKeyed"]) registerIntrinsicFunction(realmBudget,materializeFunctionProperties(constructor)[method] as SandboxClosure);
  registerIntrinsicFunction(realmBudget,concat);
  registerIntrinsicObject(realmBudget,prototype);
  registerIntrinsicObject(realmBudget,common);

  function adapter(record: IteratorWrapperState,context: SandboxCallContext): SandboxIterator {
    return {asynchronous:true,next:async ()=>{
      if (!isSandboxClosure(record.next)) throw new TypeError("Iterator next must be callable.");
      const result=await invokeBuiltinClosure(record.next,[],realmBudget,context,record.iterator);
      if (result === null || typeof result !== "object") throw new TypeError("Iterator result must be an object.");
      return result as unknown as IteratorResult<SandboxValue>;
    },getOperation:async ()=>{
      const method=await context.getProperty!(record.iterator,"return");
      if (method === undefined || method === null) return undefined;
      if (!isSandboxClosure(method)) throw new TypeError("Iterator return must be callable.");
      return async ()=>await invokeBuiltinClosure(method,[],realmBudget,context,record.iterator) as unknown as IteratorResult<SandboxValue>;
    }};
  }
  async function step(record: IteratorWrapperState,context: SandboxCallContext,skipValue=false): Promise<{value:SandboxValue;done:boolean}> {
    let result: SandboxValue;
    const release=retainValues(realmBudget,()=>[result]);
    try {
      result=await adapter(record,context).next() as unknown as SandboxValue;
      if (await context.getProperty!(result,"done")) return createIteratorResult(undefined,true,realmBudget);
      return createIteratorResult(skipValue ? undefined : await context.getProperty!(result,"value"),false,realmBudget);
    } finally {release()}
  }
  function callContext(context?: SandboxCallContext): SandboxCallContext {
    const caller: SandboxCallContext = {
      ...context,stack:context?.stack??[],thisValue:context?.thisValue,
      getProperty:context?.getProperty??((value,key)=>sandboxGetProperty(value,key,value,realmBudget,bridge))
    };
    const bridge: SandboxCallContext = {
      ...caller,
      invokeClosure:context?.invokeClosure??((callee,args,receiver,construct,newTarget)=>
        invokeBuiltinClosure(callee,args,realmBudget,caller,receiver,construct,newTarget))
    };
    return bridge;
  }
}

function complete(state: IteratorHelperState): void {
  state.status="done";
  state.outer=undefined;
  state.inner=undefined;
  state.iterables=undefined;
  state.joint=undefined;
  state.callback=undefined;
}
