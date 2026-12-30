import {reflectionMethods} from "../reflection-frame.js";
import type {PropertyOperationState} from "../property-operation-state.js";
import {formatDurationValue,type DurationFormattingState} from "../intl-duration-format-call.js";
import type { Budget } from "../budget.js";
import { getFunctionRealmPrototype } from "../function-realm.js";
import { readPropertyDescriptor } from "../accessors.js";
import { createIntlSupportedLocalesOf, canonicalizeGuestLocales, type LocaleListState } from "../intl-options.js";
import { readDurationOptions, type DurationOptionsState } from "../intl-duration-options.js";
import { readDurationRecord, type DurationRecordState } from "../intl-duration-record.js";
import { createSandboxDurationFormat, durationFormatState } from "../intl-durationformat.js";
import { createIntrinsicObject, getSandboxPropertyDescriptor, materializeFunctionProperties, setSandboxPrototype } from "../object-model.js";
import { retainValues } from "../resources.js";
import { allocateIntrinsicData, allocateProducedSandboxValue, createSandboxClosure, type SandboxClosure, type SandboxValue } from "../values.js";

const supportedLocalesOf = Intl.NumberFormat.supportedLocalesOf;

export function createDurationFormatConstructor(realmBudget: Budget): SandboxClosure {
  const prototype = createIntrinsicObject();
  const constructor = createSandboxClosure({
    guest: true, sandbox: true, name: "DurationFormat", length: 0,
    call: () => { throw new TypeError("Constructor DurationFormat requires 'new'."); },
    construct: async ([input, options], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const frame=context?.reflectionFrame;
      const state=(frame?.state ?? {phase:"prototype"}) as {
        phase:string; prototype?:SandboxValue; property?:PropertyOperationState; locales?:LocaleListState;
        options?:DurationOptionsState; result?:SandboxValue; lookup?:{value?:SandboxValue;depth?:number};
      };
      if(frame!==undefined)frame.state=state;
      const release=retainValues(budget,()=>[state]);
      try {
        if(state.phase==="prototype") {
          const target=context?.newTarget;
          const selected=target===undefined || target===constructor?prototype
            : context?.getProperty!==undefined?await context.getProperty(target,"prototype",context.sourceReference,state.property ??= {phase:"init"})
            : await readPropertyDescriptor(getSandboxPropertyDescriptor(target,"prototype",budget) ?? {value:undefined},target,context);
          state.prototype=selected!==null && typeof selected==="object"?selected:getFunctionRealmPrototype(target,"Intl.DurationFormat",prototype);
          delete state.property;state.phase="locales";
        }
        if(state.phase==="locales") {
          await canonicalizeGuestLocales(input,budget,context,state.locales ??= {phase:"init",locales:[],length:0,index:0,cursor:0});
          state.phase="options";
        }
        if(state.phase==="options") {
          const settings=await readDurationOptions(options,state.locales!.locales,budget,context,
            state.options ??= {phase:"init",index:0,converted:{},units:{},previous:""});
          state.result=createSandboxDurationFormat(settings);
          delete state.options;delete state.locales;state.phase="install";
        }
        setSandboxPrototype(state.result as object,state.prototype as object,budget,true,state.lookup ??= {});
        return allocateProducedSandboxValue(state.result!,budget);
      } finally {release();}
    }
  });
  reflectionMethods.set(constructor,"Intl.DurationFormat.create");
  const properties = materializeFunctionProperties(constructor);
  Object.defineProperty(properties, "prototype", { value: prototype, writable: false, configurable: false });
  Object.defineProperty(properties, "supportedLocalesOf", {value: createIntlSupportedLocalesOf(realmBudget, "Intl.DurationFormat.supportedLocalesOf", supportedLocalesOf), writable: true, configurable: true});
  Object.defineProperties(prototype, {
    constructor: { value: constructor, writable: true, configurable: true },
    [Symbol.toStringTag]: { value: "Intl.DurationFormat", configurable: true },
    resolvedOptions: { value: createSandboxClosure({
      guest: true, sandbox: true, name: "resolvedOptions", length: 0,
      call: (_args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        return allocateIntrinsicData({ ...durationFormatState(context?.thisValue).options }, budget);
      }
    }), writable: true, configurable: true }
  });
  for (const method of ["format", "formatToParts"] as const) {
    const callable=createSandboxClosure({
      guest: true, sandbox: true, name: method, length: 1,
      call: async ([input], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const receiver = context?.thisValue;
        const { settings } = durationFormatState(receiver);
        const frame=context?.reflectionFrame;
        const state=(frame?.state ?? {phase:"record",index:0}) as DurationFormattingState & {
          input?:DurationRecordState; record?:Awaited<ReturnType<typeof readDurationRecord>>;
        };
        if(frame!==undefined)frame.state=state;
        const release=retainValues(budget,()=>[receiver,input,state]);
        try {
          if(state.phase==="record") {
            state.record=await readDurationRecord(input,budget,context,
              state.input ??= {phase:"step",index:0,fields:Object.create(null)});
            delete state.input;state.phase="format";
          }
          return formatDurationValue(settings,state.record!,method==="formatToParts",budget,context,state);
        } finally {release();}
      }
    });
    reflectionMethods.set(callable,`Intl.DurationFormat.${method}`);
    Object.defineProperty(prototype,method,{value:callable,writable:true,configurable:true});
  }
  return constructor;
}
