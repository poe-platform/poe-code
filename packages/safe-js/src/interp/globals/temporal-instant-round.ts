import type { Budget } from "../budget.js";
import { retainValues } from "../resources.js";
import { setSandboxPrototype } from "../object-model.js";
import type { SandboxCallContext, SandboxValue } from "../values.js";
import {readTemporalInputField,readTemporalInputOption,type TemporalFieldState} from "./temporal-input-state.js";

export type InstantRoundState = {
  phase:"options"|"install";index:number;normalized:Record<string,string|number>;
  field?:TemporalFieldState;result?:SandboxValue;lookup?:{value?:SandboxValue;depth?:number};
};

const unitNanoseconds: Record<string,bigint> = {
  hour:3600000000000n, minute:60000000000n, second:1000000000n,
  millisecond:1000000n, microsecond:1000n, nanosecond:1n
};

export async function roundTemporalInstant(epoch: bigint, options: SandboxValue, budget: Budget, context: SandboxCallContext | undefined, state: InstantRoundState): Promise<bigint> {
  if (typeof options === "string") {
    options = {smallestUnit:options};
    setSandboxPrototype(options,null);
  }
  else if (options === null || typeof options !== "object") throw new TypeError("Instant rounding requires a string or options object.");
  const release = retainValues(budget,()=>[options,state]);
  try {
    const keys=["roundingIncrement","roundingMode","smallestUnit"];
    while(state.index<keys.length) {
      const key=keys[state.index]!;
      const field=state.field ??= {phase:"get",cursor:0};
      if(key==="roundingIncrement") {
        const increment=await readTemporalInputField(options,key,budget,context,field) ?? 1;
        if(typeof increment!=="number" || increment<1 || increment>1000000000)throw new RangeError("Invalid Temporal rounding increment.");
        state.normalized[key]=increment;
      } else {
        const text=await readTemporalInputOption(options,key,budget,context,field);
        if(key==="roundingMode") {
          const mode=text ?? "halfExpand";
          if(!["ceil","floor","expand","trunc","halfCeil","halfFloor","halfExpand","halfTrunc","halfEven"].includes(mode))
            throw new RangeError("Invalid Temporal rounding mode.");
          state.normalized[key]=mode;
        } else {
          if(text===undefined)throw new RangeError("Instant rounding requires smallestUnit.");
          const unit=text.endsWith("s")?text.slice(0,-1):text;
          if(!Object.hasOwn(unitNanoseconds,unit))throw new RangeError("Invalid Instant rounding unit.");
          state.normalized[key]=unit;
        }
      }
      delete state.field;state.index++;
    }
    const increment=state.normalized.roundingIncrement as number;
    const mode=state.normalized.roundingMode as string;
    const unit=state.normalized.smallestUnit as string;
    const unitLength = unitNanoseconds[unit];
    const incrementBigInt = BigInt(increment);
    const maximum = 86400000000000n / unitLength;
    if (incrementBigInt > maximum || maximum % incrementBigInt !== 0n) throw new RangeError("Rounding increment must divide a day.");
    const step = incrementBigInt * unitLength;
    // Floor division keeps the remainder positive, implementing Temporal's
    // RoundNumberToIncrementAsIfPositive even for epochs before 1970.
    let lower = epoch / step;
    if (epoch % step < 0n) lower--;
    const remainder = epoch - lower * step;
    if (remainder === 0n) return epoch;
    let up = mode === "ceil" || mode === "expand";
    if (mode.startsWith("half")) {
      const twice = remainder * 2n;
      up = twice > step || (twice === step &&
        (mode === "halfCeil" || mode === "halfExpand" || (mode === "halfEven" && lower % 2n !== 0n)));
    }
    return (lower + (up ? 1n : 0n)) * step;
  } finally { release(); }
}
