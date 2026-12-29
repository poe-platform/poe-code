import {installIteratorHelpers, stepIteratorHelper} from "./iterator-helper-operations.js";
import {createIteratorHelperFrame, iteratorHelperMethods} from "../iterator-helper-frame.js";
import { isFatalSandboxError, type Budget } from "../budget.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import { invokeBuiltinClosure } from "../builtin-call.js";
import { createDataCheckpoint } from "../data-checkpoint.js";
import { iteratorHelperStates } from "../iterator-helper.js";
import { registerBuiltinIdentities } from "../intrinsics.js";
import { createIntrinsicObject, materializeFunctionProperties, registerIntrinsicFunction, registerIntrinsicObject, setSandboxPrototype, storePrototype } from "../object-model.js";
import { retainValues } from "../resources.js";
import { installJointIteratorHelpers } from "./iterator-zip.js";
import { createSandboxClosure, isSandboxClosure, type SandboxCallContext, type SandboxClosure, type SandboxObject } from "../values.js";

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
        return stepIteratorHelper(state,operation,budget,context);
      }
    })});
  }
  installIteratorHelpers(common,prototype,realmBudget,callContext);
  for(const operation of ["next","return"] as const) iteratorHelperMethods.set(prototype[operation] as SandboxClosure,operation);
  const concat=createSandboxClosure({guest:true,sandbox:true,name:"concat",length:0,call:async (items,context)=>{
    const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
    context=callContext(context);
    const frame=context.iteratorHelperFrame??createIteratorHelperFrame("concat",context.thisValue);
    delete frame.checkpoint;
    if(frame.phase==="init"){
      const helper:SandboxObject=Object.create(null);
      iteratorHelperStates.set(helper,{method:"concat",status:"start",iterables:[],creator:concat,callback:undefined,remaining:0,index:0});
      storePrototype(helper,prototype);
      frame.result=helper;frame.phase="concat-method";
    }
    const helper=frame.result as SandboxObject;
    const iterables=iteratorHelperStates.get(helper)!.iterables!;
    const release=retainValues(budget,()=>[helper,...items]);
    try {
      for (let index=iterables.length;index<items.length;index++) {
        const iterable=items[index];
        if(!frame.visited){budget.visitNode();frame.visited=true;}
        if (iterable === null || typeof iterable !== "object") throw new TypeError("Iterator.concat inputs must be objects.");
        const open=await context.getProperty!(iterable,Symbol.iterator,context.sourceReference,
          (frame.property??={phase:"init"}) as import("../property-operation-state.js").PropertyOperationState);
        delete frame.property;
        if (!isSandboxClosure(open)) throw new TypeError("Iterator.concat inputs must be iterable.");
        iterables.push({iterable,open});
        createDataCheckpoint(budget,context)(helper,0,true);
        delete frame.visited;
      }
      createDataCheckpoint(budget,context)(helper,0,true);
      return helper;
    } catch(error){
      if(isFatalSandboxError(error) && error.budget==="steps" && context.iteratorHelperFrame!==undefined)frame.checkpoint=true;
      throw error;
    } finally {release()}
  }});
  iteratorHelperMethods.set(concat,"concat");
  Object.defineProperty(materializeFunctionProperties(constructor),"concat",{value:concat,writable:true,configurable:true});
  installJointIteratorHelpers(prototype,constructor,realmBudget,callContext);
  registerBuiltinIdentities(realmBudget,{Iterator:constructor,"%IteratorPrototype%":common,"%IteratorHelperPrototype%":prototype});
  for (const method of ["zip", "zipKeyed"]) registerIntrinsicFunction(realmBudget,materializeFunctionProperties(constructor)[method] as SandboxClosure);
  registerIntrinsicFunction(realmBudget,concat);
  registerIntrinsicObject(realmBudget,prototype);
  registerIntrinsicObject(realmBudget,common);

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
