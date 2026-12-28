const sharedPrototype = globalThis.SharedArrayBuffer?.prototype ?? Object.create(null);
import type { Budget } from "../budget.js";
import type {PropertyOperationState} from "../property-operation-state.js";
import { accessorAdapter } from "../accessors.js";
import { getFunctionRealmPrototype } from "../function-realm.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import { invokeBuiltinClosure } from "../builtin-call.js";
import {reflectionMethods} from "../reflection-frame.js";
import { registerBuiltinIdentities } from "../intrinsics.js";
import { createIntrinsicObject, getSandboxPrototype, materializeFunctionProperties, registerIntrinsicFunction, registerIntrinsicObject, setSandboxPrototype } from "../object-model.js";
import { retainValues } from "../resources.js";
import { sandboxNumber, type PrimitiveConversionState } from "../string-coercion.js";
import { createSharedArrayBufferStorage, isSandboxSharedArrayBuffer, sharedArrayBufferPrototypes, sharedArrayBufferStorage } from "../shared-array-buffer.js";
import { createSandboxClosure, isSandboxClosure, type SandboxCallContext, type SandboxClosure, type SandboxValue } from "../values.js";

const growStorage = Reflect.get(sharedPrototype,"grow") as ((length:number)=>void) | undefined;

export function createSharedArrayBufferGlobal(realmBudget:Budget): SandboxClosure {
  const prototype = createIntrinsicObject();
  const constructor = createSandboxClosure({
    guest:true,sandbox:true,name:"SharedArrayBuffer",length:1,
    call:()=>{throw new TypeError("SharedArrayBuffer requires new.");},
    construct:async (args,context)=>{
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      context=sharedBufferContext(context,budget);
      const frame = context?.reflectionFrame;
      const initial = {phase: "length"};
      const state = (frame === undefined ? initial : frame.state ??= initial) as {
        phase: string; length?: number; maximum?: number; current?: SandboxValue; prototype?: SandboxValue; result?: SharedArrayBuffer;
        conversion?: PrimitiveConversionState; property?: PropertyOperationState; lookup?: {value?: SandboxValue; depth?: number};
      };
      const release = retainValues(budget, () => [state as unknown as SandboxValue, ...args]);
      try {
        if (state.phase === "length") {
          const number = await sandboxNumber(args[0], budget, context, false,
            state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
          state.length = Number.isNaN(number) ? 0 : Math.trunc(number) + 0;
          if (state.length < 0 || !Number.isSafeInteger(state.length)) throw new RangeError("Invalid SharedArrayBuffer length.");
          delete state.conversion;
          state.phase = "options";
        }
        if (state.phase === "options") {
          if (args[1] !== null && typeof args[1] === "object")
            state.current = await context.getProperty!(args[1], "maxByteLength", undefined, state.property ??= {phase: "init"});
          delete state.property;
          state.phase = "maximum";
        }
        if (state.phase === "maximum") {
          if (state.current !== undefined) {
            const number = await sandboxNumber(state.current, budget, context, false,
              state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
            state.maximum = Number.isNaN(number) ? 0 : Math.trunc(number) + 0;
            if (!Number.isSafeInteger(state.maximum) || state.maximum < state.length!)
              throw new RangeError("Invalid SharedArrayBuffer maximum length.");
          }
          delete state.conversion;
          delete state.current;
          state.phase = "prototype";
        }
        if (state.phase === "prototype") {
          const target = context?.newTarget ?? constructor;
          state.prototype = await context.getProperty!(target, "prototype", undefined, state.property ??= {phase: "init"});
          if (state.prototype === null || typeof state.prototype !== "object")
            state.prototype = getFunctionRealmPrototype(target, "SharedArrayBuffer", prototype);
          delete state.property;
          state.phase = "allocate";
        }
        if (state.phase === "allocate") {
          state.result = createSharedArrayBufferStorage(state.length!, state.maximum, budget);
          state.phase = "install";
        }
        setSandboxPrototype(state.result!, state.prototype as object, budget, true, state.lookup ??= {});
        return state.result!;
      } finally { release(); }
    }
  });
  reflectionMethods.set(constructor,"SharedArrayBuffer.create");
  Object.defineProperty(materializeFunctionProperties(constructor),"prototype",{value:prototype,writable:false});
  Object.defineProperties(prototype,{
    constructor:{value:constructor,writable:true,configurable:true},
    [Symbol.toStringTag]:{value:"SharedArrayBuffer",configurable:true}
  });
  const species=createSandboxClosure({guest:true,sandbox:true,name:"get [Symbol.species]",length:0,
    call:(_args,context)=>context?.thisValue});
  Object.defineProperty(materializeFunctionProperties(constructor),Symbol.species,{get:accessorAdapter(species,"get"),configurable:true});
  const getters=[species];
  for (const key of ["byteLength","maxByteLength","growable"] as const) {
    const getter=createSandboxClosure({guest:true,sandbox:true,name:`get ${key}`,length:0,
      call:(_args,context)=>{
        if (!isSandboxSharedArrayBuffer(context?.thisValue)) throw new TypeError("Shared buffer getter requires shared storage.");
        return sharedArrayBufferStorage(context.thisValue)[key];
      }});
    Object.defineProperty(prototype,key,{get:accessorAdapter(getter,"get"),configurable:true});
    getters.push(getter);
  }
  Object.defineProperty(prototype,"grow",{writable:true,configurable:true,
    value:createSandboxClosure({guest:true,sandbox:true,name:"grow",length:1,
      call:async (args,context)=>{
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        context=sharedBufferContext(context,budget);
        const receiver=context?.thisValue;
        if (!isSandboxSharedArrayBuffer(receiver)||!sharedArrayBufferStorage(receiver).growable||growStorage===undefined)
          throw new TypeError("Shared buffer growth requires growable storage.");
        const frame=context?.reflectionFrame;
        const conversion=frame===undefined?undefined:frame.conversion??={phase:"exotic-get",index:0,hook:undefined};
        const release=retainValues(budget,()=>[receiver,conversion?.hook,conversion?.property,...args]);
        try {
          const value=await sandboxNumber(args[0],budget,context,false,conversion);
          const length=Number.isNaN(value)?0:Math.trunc(value);
          const storage=sharedArrayBufferStorage(receiver);
          if (!Number.isSafeInteger(length)||length<storage.byteLength||length>storage.maxByteLength)
            throw new RangeError("Invalid shared buffer growth length.");
          budget.allocateArrayLength(length);
          budget.provisionDataUsage(length-storage.byteLength)();
          Reflect.apply(growStorage,receiver,[length]);
          return undefined;
        } finally { release(); }
      }})});
  reflectionMethods.set(prototype.grow as SandboxClosure,"SharedArrayBuffer.grow");
  Object.defineProperty(prototype,"slice",{writable:true,configurable:true,
    value:createSandboxClosure({guest:true,sandbox:true,name:"slice",length:2,
      call:async (args,context)=>{
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        context=sharedBufferContext(context,budget);
        const receiver=context?.thisValue;
        if (!isSandboxSharedArrayBuffer(receiver)) throw new TypeError("Shared buffer slice requires shared storage.");
        const storage=sharedArrayBufferStorage(receiver);
        let candidate:SandboxValue;
        let result:SandboxValue;
        const release=retainValues(budget,()=>[receiver,...args,candidate,result]);
        const clamp=(value:number)=>{
          const integer=Number.isNaN(value)?0:Math.trunc(value);
          return integer<0?Math.max(storage.byteLength+integer,0):Math.min(integer,storage.byteLength);
        };
        try {
          const start=clamp(await sandboxNumber(args[0],budget,context));
          const end=args[1]===undefined?storage.byteLength:clamp(await sandboxNumber(args[1],budget,context));
          const length=Math.max(end-start,0);
          candidate=await sandboxGetProperty(receiver,"constructor",receiver,budget,context);
          if (candidate!==undefined) {
            if (candidate===null||typeof candidate!=="object") throw new TypeError("Invalid shared buffer constructor.");
            candidate=await sandboxGetProperty(candidate,Symbol.species,candidate,budget,context);
          }
          if (candidate===undefined||candidate===null||candidate===constructor) {
            result=createSharedArrayBufferStorage(length,undefined,budget);
            setSandboxPrototype(result as object,prototype,budget);
          } else {
            if (!isSandboxClosure(candidate)||candidate.construct===undefined) throw new TypeError("Shared buffer species must be a constructor.");
            result=await invokeBuiltinClosure(candidate,[length],budget,context,undefined,true);
          }
          if (!isSandboxSharedArrayBuffer(result)) throw new TypeError("Shared buffer species must return shared storage.");
          const output=sharedArrayBufferStorage(result);
          if (output.block===storage.block||output.byteLength<length) throw new TypeError("Shared buffer species must return distinct sufficient storage.");
          budget.visitNode(length);
          new Uint8Array(result,0,length).set(new Uint8Array(receiver,start,length));
          return result;
        } finally { release(); }
      }})});
  setSandboxPrototype(prototype,getSandboxPrototype(Object.create(null),realmBudget));
  sharedArrayBufferPrototypes.set(realmBudget.realm,prototype);
  registerBuiltinIdentities(realmBudget,{SharedArrayBuffer:constructor});
  registerIntrinsicFunction(realmBudget,constructor);
  for (const getter of getters) registerIntrinsicFunction(realmBudget,getter);
  registerIntrinsicObject(realmBudget,prototype);
  return constructor;
}

function sharedBufferContext(context:SandboxCallContext|undefined,budget:Budget):SandboxCallContext {
  const caller:SandboxCallContext={...context,stack:context?.stack??[],thisValue:context?.thisValue};
  const bridge:SandboxCallContext={...caller,
    invokeClosure:context?.invokeClosure??((callee,args,receiver,construct,newTarget)=>
      invokeBuiltinClosure(callee,args,budget,caller,receiver,construct,newTarget)),
    getProperty:context?.getProperty??((value,key,_source,progress)=>sandboxGetProperty(value,key,value,budget,bridge,undefined,progress))};
  return bridge;
}
