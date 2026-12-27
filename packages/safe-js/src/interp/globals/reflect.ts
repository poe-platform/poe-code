import {reflectionKey, reflectionMethods, reflectionPaths, type ReflectionOperation} from "../reflection-frame.js";
import type {PropertyOperationState} from "../property-operation-state.js";
import {createCoercionContext} from "../interpreter.js";
import {TailCallHandoff, type InvocationResult} from "../tail-call.js";
import type { Budget } from "../budget.js";
import { isGuestHostObject } from "../host-capabilities.js";
import { sandboxIsExtensible, sandboxPreventExtensions } from "../guest-proxy-extensibility.js";
import { sandboxGetPrototypeOf, sandboxSetPrototypeOf } from "../guest-proxy-prototype.js";
import { sandboxGetOwnPropertyDescriptor } from "../guest-proxy-descriptor.js";
import { sandboxDeleteProperty } from "../guest-proxy-delete.js";
import { sandboxHasProperty } from "../guest-proxy-has.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import { sandboxSetProperty } from "../guest-proxy-set.js";
import { sandboxOwnKeys } from "../guest-proxy-own-keys.js";
import { invokeBuiltinClosure } from "../builtin-call.js";
import { registerBuiltinIdentities } from "../intrinsics.js";
import { createIntrinsicObject, registerIntrinsicFunction, registerIntrinsicObject } from "../object-model.js";
import { retainValues } from "../resources.js";
import { allocateProducedSandboxValue, createSandboxClosure, isSandboxClosure, type SandboxCallContext, type SandboxObject, type SandboxValue } from "../values.js";
import { allocateReflectionResult, defineDataProperty, exposePropertyDescriptor, objectProperties, propertyDescriptor } from "./object-array.js";
import { callFunctionMethod } from "../methods/function.js";

const nativeReflectPropertyNames = Object.getOwnPropertyNames(Reflect);

export function createReflectGlobal(realmBudget: Budget): SandboxObject {
  const methods: Record<string, { length: number; call(args: readonly SandboxValue[], context: SandboxCallContext): InvocationResult | Promise<InvocationResult> }> = {
    ownKeys: { length: 1, call: async ([target], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      return allocateReflectionResult(await sandboxOwnKeys(target, budget, context, context.reflectionFrame?.property as PropertyOperationState | undefined), budget);
    } },
    getOwnPropertyDescriptor: { length: 2, call: async ([target, key], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      objectProperties(target);
      const property = await reflectionKey(key, budget, context);
      const descriptor = await sandboxGetOwnPropertyDescriptor(target, property, budget, context, context.reflectionFrame?.property as PropertyOperationState | undefined);
      return descriptor === undefined ? undefined : allocateProducedSandboxValue(exposePropertyDescriptor(descriptor, budget), budget);
    } },
    getPrototypeOf: { length: 1, call: ([target], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      return sandboxGetPrototypeOf(target, budget, context, context.reflectionFrame?.property as PropertyOperationState | undefined);
    } },
    has: { length: 2, call: async ([target, key], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      if (!isGuestHostObject(target)) objectProperties(target);
      return sandboxHasProperty(target, await reflectionKey(key, budget, context), budget, context, context.reflectionFrame?.property as PropertyOperationState | undefined);
    } },
    isExtensible: { length: 1, call: ([target], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      return sandboxIsExtensible(target, budget, context, context.reflectionFrame?.property as PropertyOperationState | undefined);
    } },
    preventExtensions: { length: 1, call: ([target], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      return sandboxPreventExtensions(target, budget, context, context.reflectionFrame?.property as PropertyOperationState | undefined);
    } },
    deleteProperty: { length: 2, call: async ([target, key], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      objectProperties(target, true);
      const property = await reflectionKey(key, budget, context);
      return sandboxDeleteProperty(target, property, budget, context, context.reflectionFrame?.property as PropertyOperationState | undefined);
    } },
    get: { length: 2, call: async (args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const [target, key] = args;
      if (!isGuestHostObject(target)) objectProperties(target);
      const property = await reflectionKey(key, budget, context);
      return sandboxGetProperty(target, property, args.length > 2 ? args[2] : target, budget, context, undefined, context.reflectionFrame?.property as PropertyOperationState | undefined);
    } },
    defineProperty: { length: 3, call: async ([target, key, input], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      objectProperties(target,true);
      const property = await reflectionKey(key,budget,context);
      const frame = context.reflectionFrame;
      const descriptor = await propertyDescriptor(input,budget,context,frame === undefined ? undefined : (frame.state ??= {phase:"has"}) as PropertyOperationState);
      return await defineDataProperty(target,property,descriptor,budget,context,false,frame?.property as PropertyOperationState | undefined);
    } },
    setPrototypeOf: { length: 2, call: ([target, prototype], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      return sandboxSetPrototypeOf(target, prototype, budget, context, context.reflectionFrame?.property as PropertyOperationState | undefined);
    } },
    set: { length: 3, call: async (args,context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const [target,key,value] = args;
      objectProperties(target,true);
      const property = await reflectionKey(key,budget,context);
      const receiver = args.length > 3 ? args[3] : target;
      return sandboxSetProperty(target, property, value, receiver, budget, context, context.reflectionFrame?.property as PropertyOperationState | undefined);
    } },
    apply: { length: 3, call: ([target,receiver,values],context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      if (!isSandboxClosure(target)) throw new TypeError("Reflect.apply requires a callable target.");
      objectProperties(values);
      return callFunctionMethod(target,"apply",[receiver,values],{budget,
        callClosure:(callee,args,_stack,thisValue)=>new TailCallHandoff(callee,thisValue,args)
      },context.stack,context);
    } },
    construct: { length: 2, call: (args,context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const [target,values] = args;
      const newTarget = args.length > 2 ? args[2] : target;
      if (!isSandboxClosure(target) || target.construct === undefined || !isSandboxClosure(newTarget) || newTarget.construct === undefined)
        throw new TypeError("Reflect.construct requires constructor targets.");
      objectProperties(values);
      const constructionContext = context.execution === undefined || context.reflectionFrame !== undefined ? context
        : createCoercionContext({...context.execution, budget, callStack: [...context.stack]});
      return callFunctionMethod(target,"apply",[undefined,values],{budget,
        callClosure:(callee,items)=>constructionContext.invokeClosure!(callee,items,undefined,true,newTarget)
      },context.stack,context);
    } }
  };
  const reflect = createIntrinsicObject({});
  for (const name of nativeReflectPropertyNames) {
    const method = methods[name];
    if (method === undefined) continue;
    const closure = createSandboxClosure({guest:true,sandbox:true,name,length:method.length,
      call: async (args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const release = retainValues(budget, () => args);
        try {
          const callerContext: SandboxCallContext = {
            ...context, stack: context?.stack ?? [], thisValue: context?.thisValue,
            getProperty: context?.getProperty ?? ((object, key) => sandboxGetProperty(object, key, object, budget, bridge))
          };
          const bridge: SandboxCallContext = { ...callerContext,
            invokeClosure: context?.invokeClosure ?? ((target, values, receiver, construct, newTarget) =>
              invokeBuiltinClosure(target, values, budget, callerContext, receiver, construct, newTarget)) };
          return await method.call(args, bridge);
        } finally { release(); }
      }
    });
    const operation=`Reflect.${name}`;
    if(Object.hasOwn(reflectionPaths,operation))reflectionMethods.set(closure,operation as ReflectionOperation);
    Object.defineProperty(reflect,name,{value:closure,writable:true,configurable:true});
  }
  Object.defineProperty(reflect,Symbol.toStringTag,{value:"Reflect",configurable:true});
  registerBuiltinIdentities(realmBudget,{Reflect:reflect});
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(reflect))) {
    if (isSandboxClosure(descriptor.value)) registerIntrinsicFunction(realmBudget,descriptor.value);
  }
  registerIntrinsicObject(realmBudget,reflect);
  return reflect;
}
