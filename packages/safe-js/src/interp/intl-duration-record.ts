import {Temporal as TemporalBackend} from "temporal-polyfill/full/implementation";
import type { Budget } from "./budget.js";
import {readIntlProperty} from "./intl-options.js";
import {sandboxNumber,type PrimitiveConversionState} from "./string-coercion.js";
import type {PropertyOperationState} from "./property-operation-state.js";
import { retainValues } from "./resources.js";
import type { SandboxCallContext, SandboxValue } from "./values.js";
import { isSandboxTemporalDuration, temporalDurationFields, temporalDurationFieldNames } from "./temporal-duration.js";

export type DurationRecordState = {
  phase:"step" | "get" | "convert" | "string"; index:number; fields:Record<string,number>;
  source?:string; current?:SandboxValue; property?:PropertyOperationState; conversion?:PrimitiveConversionState;
};

export async function readDurationRecord(input: SandboxValue, budget: Budget, context?: SandboxCallContext,
  state: DurationRecordState = {phase:"step",index:0,fields:Object.create(null)}) {
  if (isSandboxTemporalDuration(input)) return { ...temporalDurationFields(input) };
  const record = { years: 0, months: 0, weeks: 0, days: 0, hours: 0, minutes: 0, seconds: 0, milliseconds: 0, microseconds: 0, nanoseconds: 0 };
  if (typeof input === "string") {
    state.phase="string";state.source=input;
    budget.allocateString(input);
    while(state.index<input.length){budget.visitNode();state.index++;}
    const duration=TemporalBackend.Duration.from(input);
    for(const key of temporalDurationFieldNames)record[key]=duration[key];
    return record;
  }
  if (typeof input !== "object" || input === null) throw new TypeError("Expected a duration object.");
  const release = retainValues(budget, () => [input, record, state]);
  try {
    const keys=["days","hours","microseconds","milliseconds","minutes","months","nanoseconds","seconds","weeks","years"];
    while(state.index<keys.length){
      const key=keys[state.index]!;
      if(state.phase==="step"){budget.visitNode();state.phase="get";}
      if(state.phase==="get"){
        state.current=await readIntlProperty(input,key,budget,context,state.property ??= {phase:"init"});
        delete state.property;state.phase="convert";
      }
      if(state.current!==undefined){
        const value=await sandboxNumber(state.current,budget,context,false,state.conversion ??= {phase:"exotic-get",index:0,hook:undefined});
        if(!Number.isInteger(value))throw new RangeError("Duration fields must be finite integers.");
        state.fields[key]=value===0?0:value;
      }
      delete state.current;delete state.conversion;state.index++;state.phase="step";
    }
    if(Object.keys(state.fields).length===0)throw new TypeError("Expected at least one duration field.");
    Object.assign(record,state.fields);
    let sign = 0;
    for (const value of Object.values(record)) {
      const current = Math.sign(value);
      if (current !== 0) {
        if (sign !== 0 && sign !== current) throw new RangeError("Duration fields must have the same sign.");
        sign = current;
      }
    }
    if ([record.years, record.months, record.weeks].some(value => Math.abs(value) >= 2 ** 32))
      throw new RangeError("Duration calendar fields exceed their limit.");
    const nanoseconds = BigInt(record.days) * 86400000000000n + BigInt(record.hours) * 3600000000000n +
      BigInt(record.minutes) * 60000000000n + BigInt(record.seconds) * 1000000000n +
      BigInt(record.milliseconds) * 1000000n + BigInt(record.microseconds) * 1000n + BigInt(record.nanoseconds);
    const limit = (2n ** 53n) * 1000000000n;
    if (nanoseconds <= -limit || nanoseconds >= limit) throw new RangeError("Duration time fields exceed their limit.");
    return record;
  } finally { release(); }
}
