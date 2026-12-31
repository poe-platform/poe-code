import { Temporal as TemporalBackend } from "../../intl-data/dist/temporal-engine.js";
import {isFatalSandboxError,resumableBudgetErrors,type Budget} from "../budget.js";
import { parseTemporalTimeZoneString } from "../temporal-time-zone-string.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import { retainValues } from "../resources.js";
import { isSandboxTemporalZonedDateTime, temporalZonedDateTimeFields } from "../temporal-zoned-date-time.js";
import type { SandboxCallContext, SandboxValue } from "../values.js";
import {readTemporalInputOption,type TemporalFieldState} from "./temporal-input-state.js";

export async function formatTemporalInstant(epoch: bigint, options: SandboxValue, budget: Budget, context?: SandboxCallContext): Promise<string> {
  if (options!==undefined && (options===null || typeof options!=="object"))
    throw new TypeError("Temporal formatting options must be an object.");
  const frame=context?.reflectionFrame;
  const state=(frame?.state ?? {phase:"options",index:0,normalized:{roundingMode:"trunc"}}) as {
    phase:"options"|"format"|"result";index:number;normalized:Record<string,string|number>;field?:TemporalFieldState;result?:string;
  };
  if(frame!==undefined)frame.state=state as unknown as SandboxValue;
  const normalized=state.normalized;
  const release=retainValues(budget,()=>[options,state]);
  try {
    if(state.phase==="options") {
      const keys=["fractionalSecondDigits","roundingMode","smallestUnit","timeZone"];
      while(state.index<keys.length) {
        const key=keys[state.index]!,field=state.field ??= {phase:"get",cursor:0};
        if((key==="fractionalSecondDigits" || key==="timeZone") && field.phase==="get") {
          field.current=options===undefined?undefined:await sandboxGetProperty(options,key,options,budget,context,undefined,field.property ??= {phase:"init"});
          delete field.property;field.phase=field.current===undefined?"done":"convert";
        }
        if(key==="fractionalSecondDigits" && field.phase==="convert" && typeof field.current==="number") {
          const digits=Math.floor(field.current);
          if(!Number.isFinite(digits) || digits<0 || digits>9)throw new RangeError("Invalid fractional second digits.");
          normalized[key]=digits===0?0:digits;
        } else if(key==="timeZone") {
          const unit=normalized.smallestUnit;
          if(unit!==undefined && !["minute","second","millisecond","microsecond","nanosecond"].includes(String(unit)))
            throw new RangeError("Invalid Instant formatting unit.");
          if(field.phase==="convert") {
            if(isSandboxTemporalZonedDateTime(field.current))field.current=temporalZonedDateTimeFields(field.current).timeZone;
            if(typeof field.current!=="string")throw new TypeError("Time zone must be a string or ZonedDateTime.");
            field.phase="text";
          }
          if(field.phase==="text") {
            const zone=field.current as string;
            while(field.cursor<zone.length){budget.visitNode();field.cursor++;}
            field.current=parseTemporalTimeZoneString(zone);field.cursor=0;field.phase="done";
          }
          if(field.current!==undefined)normalized[key]=budget.allocateString(field.current as string);
        } else {
          const text=await readTemporalInputOption(options,key,budget,context,field);
          if(text!==undefined) {
            if(key==="fractionalSecondDigits") {
              if(text!=="auto")throw new RangeError("Invalid fractional second digits.");
              normalized[key]=text;
            } else if(key==="roundingMode") {
              if(!["ceil","floor","expand","trunc","halfCeil","halfFloor","halfExpand","halfTrunc","halfEven"].includes(text))
                throw new RangeError("Invalid Temporal rounding mode.");
              normalized[key]=text;
            } else {
              const unit=text.endsWith("s")?text.slice(0,-1):text;
              if((unit==="auto" && text!=="auto") || !["year","month","week","day","hour","minute","second","millisecond","microsecond","nanosecond","auto"].includes(unit))
                throw new RangeError("Invalid Temporal unit.");
              normalized[key]=unit;
            }
          }
        }
        delete state.field;state.index++;
      }
      state.phase="format";
    }
    if(state.phase==="format") {
      // Exact-time rounding uses positive-direction semantics even before the epoch.
      if(normalized.roundingMode==="trunc")normalized.roundingMode="floor";
      else if(normalized.roundingMode==="expand")normalized.roundingMode="ceil";
      else if(normalized.roundingMode==="halfTrunc")normalized.roundingMode="halfFloor";
      else if(normalized.roundingMode==="halfExpand")normalized.roundingMode="halfCeil";
      state.result=new TemporalBackend.Instant(epoch).toString(normalized);state.phase="result";
    }
    return budget.allocateString(state.result!);
  } catch(error) {
    if(frame?.state===state && isFatalSandboxError(error) && error.budget==="stringLength")resumableBudgetErrors.add(error);
    throw error;
  } finally {release();}
}
