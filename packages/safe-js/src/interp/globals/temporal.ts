import type { PropertyOperationState } from "../property-operation-state.js";
import { reflectionMethods } from "../reflection-frame.js";
import {isFatalSandboxError,resumableBudgetErrors,type Budget} from "../budget.js";
import { prepareTemporalString } from "../temporal-offset-validation.js";
import { Temporal as TemporalBackend } from "../../intl-data/dist/temporal-engine.js";
import { accessorAdapter } from "../accessors.js";
import { createDataCheckpoint } from "../data-checkpoint.js";
import { formatDateLocale } from "../date-locale.js";
import { getFunctionRealmPrototype, registerRealmPrototype } from "../function-realm.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import { registerBuiltinIdentities } from "../intrinsics.js";
import { createIntrinsicObject, getSandboxPrototype, materializeFunctionProperties, registerIntrinsicFunction, registerIntrinsicObject, setSandboxPrototype } from "../object-model.js";
import { retainValues } from "../resources.js";
import { objectToPrimitive, sandboxNumber, type PrimitiveConversionState } from "../string-coercion.js";
import { createSandboxTemporalInstant, isSandboxTemporalInstant, temporalInstantEpoch } from "../temporal-instant.js";
import { createSandboxClosure, type SandboxCallContext, type SandboxClosure, type SandboxValue } from "../values.js";
import { budgetedBigInt } from "./bigint.js";
import { formatTemporalInstant } from "./temporal-instant-format.js";
import { roundTemporalInstant, type InstantRoundState } from "./temporal-instant-round.js";
import { readTemporalDuration, type TemporalDurationInputState } from "./temporal-duration-input.js";
import { createTemporalDurationConstructor } from "./temporal-duration.js";
import { createTemporalPlainTimeConstructor } from "./temporal-plain-time.js";
import { createTemporalPlainDateTimeConstructor } from "./temporal-plain-date-time.js";
import { createTemporalPlainDateConstructor } from "./temporal-plain-date.js";
import { createTemporalPlainMonthDayConstructor } from "./temporal-plain-month-day.js";
import { createTemporalPlainYearMonthConstructor } from "./temporal-plain-year-month.js";
import { createTemporalZonedDateTimeConstructor } from "./temporal-zoned-date-time.js";
import type {TemporalDifferenceOptionsState} from "./temporal-difference-options.js";
import { differenceTemporalInstant } from "./temporal-instant-difference.js";
import { createSandboxTemporalZonedDateTime, isSandboxTemporalZonedDateTime, temporalZonedDateTimeFields } from "../temporal-zoned-date-time.js";
import { parseTemporalTimeZoneString } from "../temporal-time-zone-string.js";
import { createTemporalNowNamespace } from "./temporal-now.js";

type InstantInputState = {
  phase: "value" | "cost" | "done"; index: number; current?: SandboxValue; epoch?: bigint;
  conversion?: PrimitiveConversionState;
};

export function createTemporalGlobal(realmBudget: Budget, clock: SandboxClosure, defaultTimeZone: SandboxClosure) {
  const namespace=createIntrinsicObject();
  const prototype=createIntrinsicObject();
  const durationConstructor=createTemporalDurationConstructor(realmBudget);
  const durationPrototype=Object.getOwnPropertyDescriptor(materializeFunctionProperties(durationConstructor),"prototype")!.value as object;
  const plainTimeConstructor=createTemporalPlainTimeConstructor(realmBudget,durationPrototype);
  const plainTimePrototype=Object.getOwnPropertyDescriptor(materializeFunctionProperties(plainTimeConstructor),"prototype")!.value as object;
  const plainDateTimePrototype=createIntrinsicObject();
  const zonedDateTimePrototype=createIntrinsicObject();
  const plainMonthDayPrototype=createIntrinsicObject();
  const plainYearMonthPrototype=createIntrinsicObject();
  const plainDateConstructor=createTemporalPlainDateConstructor(realmBudget,durationPrototype,plainDateTimePrototype,zonedDateTimePrototype,plainMonthDayPrototype,plainYearMonthPrototype);
  const plainDatePrototype=Object.getOwnPropertyDescriptor(materializeFunctionProperties(plainDateConstructor),"prototype")!.value as object;
  const constructor: SandboxClosure=createSandboxClosure({
    guest:true,sandbox:true,name:"Instant",length:1,
    call:()=>{throw new TypeError("Temporal.Instant requires new.");},
    construct:async ([input],context)=>{
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const frame = context?.reflectionFrame;
      const state = (frame?.state ?? {phase: "value", index: 0}) as {
        phase: "value" | "cost" | "prototype" | "install"; index: number; value?: SandboxValue;
        conversion?: PrimitiveConversionState; result?: SandboxValue; prototype?: SandboxValue;
        property?: PropertyOperationState; lookup?: {value?: SandboxValue; depth?: number};
      };
      if (frame !== undefined) frame.state = state;
      const release = retainValues(budget, () => [input, state]);
      try {
        if (state.phase === "value") {
          state.value = input !== null && typeof input === "object"
            ? await objectToPrimitive(input, budget, context, new Set(), "number", false,
              state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : input;
          delete state.conversion;
          state.phase = "cost";
        }
        if (state.phase === "cost") {
          state.value = budgetedBigInt(state.value, budget, false, state);
          state.result = createSandboxTemporalInstant(state.value);
          state.index = 0;
          state.phase = "prototype";
        }
        if (state.phase === "prototype") {
          const target = context?.newTarget ?? constructor;
          const selected = await sandboxGetProperty(target, "prototype", target, budget, context, undefined, state.property ??= {phase: "init"});
          state.prototype = selected !== null && typeof selected === "object" ? selected : getFunctionRealmPrototype(target, "Temporal.Instant", prototype);
          delete state.property;
          state.phase = "install";
        }
        setSandboxPrototype(state.result as object, state.prototype as object, budget, true, state.lookup ??= {});
        createDataCheckpoint(budget, context)(state.result!, 0, true);
        return state.result!;
      } catch (error) {
        if (frame?.state === state && state.phase === "install" && isFatalSandboxError(error) && error.budget === "dataSize")
          resumableBudgetErrors.add(error);
        throw error;
      } finally { release(); }
    }
  });
  reflectionMethods.set(constructor, "Temporal.Instant.create");
  Object.defineProperty(materializeFunctionProperties(constructor),"prototype",{value:prototype,writable:false});
  Object.defineProperties(prototype,{
    constructor:{value:constructor,writable:true,configurable:true},
    [Symbol.toStringTag]:{value:"Temporal.Instant",configurable:true}
  });
  const getters: SandboxClosure[]=[];
  const factories: SandboxClosure[]=[];
  const arithmetic: SandboxClosure[]=[];
  for (const name of ["until","since"] as const) {
    const method=createSandboxClosure({guest:true,sandbox:true,name,length:1,
      call:async ([other,options],context)=>{
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const epoch=temporalInstantEpoch(context?.thisValue);
        const frame=context?.reflectionFrame;
        const state=(frame?.state ?? {phase:"input",input:{phase:"value",index:0},index:0,normalized:Object.create(null)}) as TemporalDifferenceOptionsState & {
          phase:"input"|"options"|"install";input:InstantInputState;result?:SandboxValue;lookup?:{value?:SandboxValue;depth?:number};
        };
        if(frame!==undefined)frame.state=state as unknown as SandboxValue;
        const release=retainValues(budget,()=>[other,options,state]);
        try {
          if(state.phase==="input") {
            await toInstantEpoch(other,context,state.input);state.phase="options";
          }
          if(state.phase==="options") {
            state.result=await differenceTemporalInstant(name,epoch,state.input.epoch!,options,budget,context,state);
            state.phase="install";
          }
          setSandboxPrototype(state.result as object,durationPrototype,budget,true,state.lookup ??= {});
          createDataCheckpoint(budget,context)(state.result!,0,true);
          return state.result!;
        } catch(error) {
          if(frame?.state===state && state.phase==="install" && isFatalSandboxError(error) && error.budget==="dataSize")
            resumableBudgetErrors.add(error);
          throw error;
        } finally {release();}
      }});
    Object.defineProperty(prototype,name,{value:method,writable:true,configurable:true});
    reflectionMethods.set(method,`Temporal.Instant.${name}`);
    arithmetic.push(method);
  }
  for (const name of ["add","subtract"] as const) {
    const method=createSandboxClosure({guest:true,sandbox:true,name,length:1,
      call:async ([input],context)=>{
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const epoch=temporalInstantEpoch(context?.thisValue);
        const frame=context?.reflectionFrame;
        const state=(frame?.state ?? {phase:"duration",input:{phase:"input",index:0,cursor:0,fields:Object.create(null)}}) as {
          phase:"duration"|"install";input:TemporalDurationInputState;result?:SandboxValue;lookup?:{value?:SandboxValue;depth?:number};
        };
        if(frame!==undefined)frame.state=state as unknown as SandboxValue;
        const release=retainValues(budget,()=>[input,state]);
        try {
          if(state.phase==="duration") {
            const duration=await readTemporalDuration(input,budget,context,state.input);
            if (duration.years!==0 || duration.months!==0 || duration.weeks!==0 || duration.days!==0)
              throw new RangeError("Instant arithmetic does not accept calendar units.");
            const seconds=(BigInt(duration.hours)*60n+BigInt(duration.minutes))*60n+BigInt(duration.seconds);
            const nanoseconds=((seconds*1000n+BigInt(duration.milliseconds))*1000n+BigInt(duration.microseconds))*1000n+BigInt(duration.nanoseconds);
            state.result=createSandboxTemporalInstant(epoch+(name==="add"?nanoseconds:-nanoseconds));
            state.phase="install";
          }
          setSandboxPrototype(state.result as object,prototype,budget,true,state.lookup ??= {});
          createDataCheckpoint(budget,context)(state.result!,0,true);
          return state.result!;
        } catch(error) {
          if(frame?.state===state && state.phase==="install" && isFatalSandboxError(error) && error.budget==="dataSize")
            resumableBudgetErrors.add(error);
          throw error;
        } finally {release();}
      }});
    Object.defineProperty(prototype,name,{value:method,writable:true,configurable:true});
    reflectionMethods.set(method,`Temporal.Instant.${name}`);
    arithmetic.push(method);
  }
  for (const name of ["fromEpochMilliseconds","fromEpochNanoseconds","from"] as const) {
    const factory=createSandboxClosure({guest:true,sandbox:true,name,length:1,
      call:async ([input],context)=>{
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const frame=context?.reflectionFrame;
        const state=(frame?.state ?? {phase:"value",index:0}) as {
          phase:"value"|"cost"|"install";index:number;value?:SandboxValue;conversion?:PrimitiveConversionState;
          result?:SandboxValue;lookup?:{value?:SandboxValue;depth?:number};
        };
        if(frame!==undefined)frame.state=state;
        const release=retainValues(budget,()=>[input,state]);
        try {
          if(state.phase==="value") {
            if(name==="from" && (isSandboxTemporalInstant(input) || isSandboxTemporalZonedDateTime(input))) {
              state.result=createSandboxTemporalInstant(isSandboxTemporalInstant(input)?temporalInstantEpoch(input):temporalZonedDateTimeFields(input).epochNanoseconds);
              state.phase="install";
            } else {
              state.value=name==="fromEpochMilliseconds"
                ?await sandboxNumber(input,budget,context,false,state.conversion ??= {phase:"exotic-get",index:0,hook:undefined})
                :input!==null && typeof input==="object"
                  ?await objectToPrimitive(input,budget,context,new Set(),name==="from"?"string":"number",false,
                    state.conversion ??= {phase:"exotic-get",index:0,hook:undefined}):input;
              delete state.conversion;state.phase="cost";
            }
          }
          if(state.phase==="cost") {
            if(name==="from") {
              if(typeof state.value!=="string")throw new TypeError("Instant input must be a string or Temporal value.");
              budget.allocateString(state.value);
              while(state.index<state.value.length){budget.visitNode();state.index++;}
              const source=budget.allocateString(prepareTemporalString(state.value));
              state.result=createSandboxTemporalInstant(TemporalBackend.Instant.from(source).epochNanoseconds);
            } else {
              const epoch=name==="fromEpochNanoseconds"?budgetedBigInt(state.value,budget,false,state):BigInt(state.value as number)*1000000n;
              state.result=createSandboxTemporalInstant(epoch);
            }
            delete state.value;state.index=0;state.phase="install";
          }
          setSandboxPrototype(state.result as object,prototype,budget,true,state.lookup ??= {});
          createDataCheckpoint(budget,context)(state.result!,0,true);
          return state.result!;
        } catch (error) {
          if (frame?.state === state && state.phase === "install" && isFatalSandboxError(error) && error.budget === "dataSize")
            resumableBudgetErrors.add(error);
          throw error;
        } finally {release();}
      }});
    Object.defineProperty(materializeFunctionProperties(constructor),name,{value:factory,writable:true,configurable:true});
    reflectionMethods.set(factory,`Temporal.Instant.${name}`);
    factories.push(factory);
  }
  const compare=createSandboxClosure({guest:true,sandbox:true,name:"compare",length:2,
    call:async ([first,second],context)=>{
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const frame=context?.reflectionFrame;
      const state=(frame?.state ?? {phase:"first",input:{phase:"value",index:0}}) as {
        phase:"first"|"second";input:InstantInputState;first?:bigint;
      };
      if(frame!==undefined)frame.state=state;
      const release=retainValues(budget,()=>[first,second,state]);
      try {
        if(state.phase==="first") {
          state.first=await toInstantEpoch(first,context,state.input);
          state.input={phase:"value",index:0};state.phase="second";
        }
        const secondEpoch=await toInstantEpoch(second,context,state.input);
        return state.first!<secondEpoch?-1:state.first!>secondEpoch?1:0;
      } finally {release();}
    }});
  reflectionMethods.set(compare,"Temporal.Instant.compare");
  Object.defineProperty(materializeFunctionProperties(constructor),"compare",{value:compare,writable:true,configurable:true});
  const equals=createSandboxClosure({guest:true,sandbox:true,name:"equals",length:1,
    call:async ([other],context)=>{
      const budget=realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const epoch=temporalInstantEpoch(context?.thisValue),frame=context?.reflectionFrame;
      const state=(frame?.state ?? {phase:"second",input:{phase:"value",index:0}}) as {
        phase:"second";input:InstantInputState;
      };
      if(frame!==undefined)frame.state=state;
      const release=retainValues(budget,()=>[other,state]);
      try {return epoch===await toInstantEpoch(other,context,state.input);}
      finally {release();}
    }});
  reflectionMethods.set(equals,"Temporal.Instant.equals");
  const round=createSandboxClosure({guest:true,sandbox:true,name:"round",length:1,
    call:async ([options],context)=>{
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const epoch=temporalInstantEpoch(context?.thisValue);
      const frame=context?.reflectionFrame;
      const state=(frame?.state ?? {phase:"options",index:0,normalized:Object.create(null)}) as InstantRoundState;
      if(frame!==undefined)frame.state=state as unknown as SandboxValue;
      const release=retainValues(budget,()=>[options,state]);
      try {
        if(state.phase==="options") {
          state.result=createSandboxTemporalInstant(await roundTemporalInstant(epoch,options,budget,context,state));
          state.phase="install";
        }
        setSandboxPrototype(state.result as object,prototype,budget,true,state.lookup ??= {});
        createDataCheckpoint(budget,context)(state.result!,0,true);
        return state.result!;
      } catch(error) {
        if(frame?.state===state && state.phase==="install" && isFatalSandboxError(error) && error.budget==="dataSize")
          resumableBudgetErrors.add(error);
        throw error;
      } finally {release();}
    }});
  reflectionMethods.set(round,"Temporal.Instant.round");
  const valueOf=createSandboxClosure({guest:true,sandbox:true,name:"valueOf",length:0,
    call:()=>{throw new TypeError("Temporal Instant cannot be converted to a primitive value.");}});
  const toString=createSandboxClosure({guest:true,sandbox:true,name:"toString",length:0,
    call:([options],context)=>{
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      return formatTemporalInstant(temporalInstantEpoch(context?.thisValue),options,budget,context);
    }});
  reflectionMethods.set(toString,"Temporal.Instant.toString");
  const toJSON=createSandboxClosure({guest:true,sandbox:true,name:"toJSON",length:0,
    call:(_args,context)=>{
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      return formatTemporalInstant(temporalInstantEpoch(context?.thisValue),undefined,budget,context);
    }});
  reflectionMethods.set(toJSON,"Temporal.Instant.toJSON");
  const toLocaleString=createSandboxClosure({guest:true,sandbox:true,name:"toLocaleString",length:0,
    call:(args,context)=>{
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const epoch=temporalInstantEpoch(context?.thisValue);
      const quotient=epoch/1000000n;
      const milliseconds=Number(epoch<0n && epoch%1000000n!==0n?quotient-1n:quotient);
      return formatDateLocale("toLocaleString",milliseconds,args,budget,context);
    }});
  reflectionMethods.set(toLocaleString,"Temporal.Instant.toLocaleString");
  const toZonedDateTimeISO=createSandboxClosure({guest:true,sandbox:true,name:"toZonedDateTimeISO",length:1,
    call:([input],context)=>{
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const epoch=temporalInstantEpoch(context?.thisValue);
      const frame=context?.reflectionFrame;
      const state=(frame?.state ?? {phase:"input",index:0}) as {
        phase:"input"|"cost"|"zone"|"create"|"install";index:number;source?:string;timeZone?:string;result?:SandboxValue;lookup?:{value?:SandboxValue;depth?:number};
      };
      if(frame!==undefined)frame.state=state as unknown as SandboxValue;
      const release=retainValues(budget,()=>[input,state]);
      try {
        if(state.phase==="input") {
          if(isSandboxTemporalZonedDateTime(input)){state.timeZone=temporalZonedDateTimeFields(input).timeZone;state.phase="create";}
          else {
            if(typeof input!=="string")throw new TypeError("Time zone must be a string or ZonedDateTime.");
            state.source=input;state.phase="cost";
          }
        }
        if(state.phase==="cost") {
          while(state.index<state.source!.length){budget.visitNode();state.index++;}
          state.timeZone=parseTemporalTimeZoneString(state.source!);delete state.source;state.index=0;state.phase="zone";
        }
        if(state.phase==="zone") {budget.allocateString(state.timeZone!);state.phase="create";}
        if(state.phase==="create") {
          state.result=createSandboxTemporalZonedDateTime({epochNanoseconds:epoch,timeZone:state.timeZone!,calendar:"iso8601"});state.phase="install";
        }
        setSandboxPrototype(state.result as object,zonedDateTimePrototype,budget,true,state.lookup ??= {});
        createDataCheckpoint(budget,context)(state.result!,0,true);
        return state.result!;
      } catch(error) {
        if(frame?.state===state && isFatalSandboxError(error) &&
            (error.budget==="stringLength" || state.phase==="install" && error.budget==="dataSize"))resumableBudgetErrors.add(error);
        throw error;
      } finally {release();}
    }});
  reflectionMethods.set(toZonedDateTimeISO,"Temporal.Instant.toZonedDateTimeISO");
  Object.defineProperties(prototype,{
    toZonedDateTimeISO:{value:toZonedDateTimeISO,writable:true,configurable:true},
    equals:{value:equals,writable:true,configurable:true},
    round:{value:round,writable:true,configurable:true},
    valueOf:{value:valueOf,writable:true,configurable:true},
    toString:{value:toString,writable:true,configurable:true},
    toJSON:{value:toJSON,writable:true,configurable:true},
    toLocaleString:{value:toLocaleString,writable:true,configurable:true}
  });
  for (const name of ["epochNanoseconds","epochMilliseconds"] as const) {
    const getter=createSandboxClosure({guest:true,sandbox:true,name:`get ${name}`,length:0,
      call:(_args,context)=>{
        const epoch=temporalInstantEpoch(context?.thisValue);
        if (name==="epochNanoseconds") return epoch;
        const quotient=epoch/1000000n;
        return Number(epoch<0n && epoch%1000000n!==0n?quotient-1n:quotient);
      }});
    Object.defineProperty(prototype,name,{get:accessorAdapter(getter,"get"),configurable:true});
    getters.push(getter);
  }
  Object.defineProperties(namespace,{
    Now:{value:createTemporalNowNamespace(realmBudget,clock,defaultTimeZone,{
      Instant:prototype,ZonedDateTime:zonedDateTimePrototype,PlainDateTime:plainDateTimePrototype,
      PlainDate:plainDatePrototype,PlainTime:plainTimePrototype
    }),writable:true,configurable:true},
    PlainMonthDay:{value:createTemporalPlainMonthDayConstructor(realmBudget,plainDatePrototype,plainMonthDayPrototype),writable:true,configurable:true},
    PlainYearMonth:{value:createTemporalPlainYearMonthConstructor(realmBudget,plainYearMonthPrototype,plainDatePrototype,durationPrototype),writable:true,configurable:true},
    Duration:{value:durationConstructor,writable:true,configurable:true},
    PlainTime:{value:plainTimeConstructor,writable:true,configurable:true},
    PlainDateTime:{value:createTemporalPlainDateTimeConstructor(realmBudget,plainTimePrototype,durationPrototype,plainDatePrototype,plainDateTimePrototype,zonedDateTimePrototype),writable:true,configurable:true},
    PlainDate:{value:plainDateConstructor,writable:true,configurable:true},
    ZonedDateTime:{value:createTemporalZonedDateTimeConstructor(realmBudget,prototype,plainDatePrototype,plainTimePrototype,plainDateTimePrototype,durationPrototype,zonedDateTimePrototype),writable:true,configurable:true},
    Instant:{value:constructor,writable:true,configurable:true},
    [Symbol.toStringTag]:{value:"Temporal",configurable:true}
  });
  setSandboxPrototype(prototype,getSandboxPrototype(Object.create(null),realmBudget));
  setSandboxPrototype(namespace,getSandboxPrototype(Object.create(null),realmBudget));
  registerRealmPrototype(realmBudget,"Temporal.Instant",prototype);
  registerBuiltinIdentities(realmBudget,{Temporal:namespace});
  for (const fn of [constructor,...getters,...factories,...arithmetic,compare,equals,round,valueOf,toString,toJSON,toLocaleString,toZonedDateTimeISO]) registerIntrinsicFunction(realmBudget,fn);
  registerIntrinsicObject(realmBudget,prototype);
  registerIntrinsicObject(realmBudget,namespace);
  return namespace;

  async function toInstantEpoch(input: SandboxValue,context?: SandboxCallContext,progress?:InstantInputState): Promise<bigint> {
    const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
    const state=progress ?? {phase:"value",index:0};
    if(state.phase==="value") {
      if(isSandboxTemporalInstant(input) || isSandboxTemporalZonedDateTime(input)) {
        state.epoch=isSandboxTemporalInstant(input)?temporalInstantEpoch(input):temporalZonedDateTimeFields(input).epochNanoseconds;
        state.phase="done";
      } else {
        state.current=input!==null && typeof input==="object"
          ?await objectToPrimitive(input,budget,context,new Set(),"string",false,state.conversion ??= {phase:"exotic-get",index:0,hook:undefined}):input;
        delete state.conversion;state.phase="cost";
      }
    }
    if(state.phase==="cost") {
      if(typeof state.current!=="string")throw new TypeError("Instant input must be a string or Temporal value.");
      budget.allocateString(state.current);
      while(state.index<state.current.length){budget.visitNode();state.index++;}
      state.epoch=TemporalBackend.Instant.from(budget.allocateString(prepareTemporalString(state.current))).epochNanoseconds;
      delete state.current;state.index=0;state.phase="done";
    }
    return state.epoch!;
  }
}
