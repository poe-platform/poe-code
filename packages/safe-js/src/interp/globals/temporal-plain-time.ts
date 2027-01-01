import {isFatalSandboxError, resumableBudgetErrors, type Budget} from "../budget.js";
import {reflectionMethods} from "../reflection-frame.js";
import type {TemporalInputState} from "./temporal-input-state.js";
import { Temporal as Backend } from "../../intl-data/dist/temporal-engine.js";
import { accessorAdapter } from "../accessors.js";
import { createDataCheckpoint } from "../data-checkpoint.js";
import { getFunctionRealmPrototype, registerRealmPrototype } from "../function-realm.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import { createIntrinsicObject, getSandboxPrototype, materializeFunctionProperties, registerIntrinsicFunction, registerIntrinsicObject, setSandboxPrototype } from "../object-model.js";
import { retainValues } from "../resources.js";
import type {PropertyOperationState} from "../property-operation-state.js";
import { sandboxNumber, type PrimitiveConversionState } from "../string-coercion.js";
import { createSandboxTemporalPlainTime, temporalPlainTimeFieldNames, temporalPlainTimeFields, type TemporalPlainTimeFields } from "../temporal-plain-time.js";
import { createSandboxClosure, type SandboxClosure, type SandboxValue } from "../values.js";
import { readTemporalPlainTime } from "./temporal-plain-time-input.js";
import { readTemporalDuration, type TemporalDurationInputState } from "./temporal-duration-input.js";
import { formatTemporalPlainTime } from "./temporal-plain-time-format.js";
import { roundTemporalPlainTime, type PlainTimeRoundState } from "./temporal-plain-time-round.js";
import { readTemporalDifferenceOptions, type TemporalDifferenceOptionsState } from "./temporal-difference-options.js";
import { createSandboxTemporalDuration, temporalDurationFieldNames } from "../temporal-duration.js";
import { formatTemporalPlainTimeLocale } from "./temporal-plain-time-locale.js";

export function createTemporalPlainTimeConstructor(realmBudget: Budget, durationPrototype: object): SandboxClosure {
  const prototype = createIntrinsicObject();
  const constructor: SandboxClosure = createSandboxClosure({
    guest: true, sandbox: true, name: "PlainTime", length: 0,
    call: () => { throw new TypeError("Temporal.PlainTime requires new."); },
    construct: async (args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const frame=context?.reflectionFrame;
      const state=(frame?.state ?? {phase:"fields",index:0,fields:Object.create(null)}) as {
        phase:string;index:number;fields:Record<string,number>;conversion?:PrimitiveConversionState;
        result?:SandboxValue;prototype?:SandboxValue;property?:PropertyOperationState;lookup?:{value?:SandboxValue;depth?:number};
      };
      if(frame!==undefined)frame.state=state;
      const release=retainValues(budget,()=>[args,state]);
      try {
        if(state.phase==="fields") {
          while(state.index<temporalPlainTimeFieldNames.length) {
            const input=args[state.index];
            const number=input===undefined?0:await sandboxNumber(input,budget,context,false,
              state.conversion ??= {phase:"exotic-get",index:0,hook:undefined});
            if(!Number.isFinite(number))throw new RangeError("PlainTime fields must be finite numbers.");
            state.fields[temporalPlainTimeFieldNames[state.index]!]=Math.trunc(number) || 0;
            delete state.conversion;state.index++;
          }
          state.result=createSandboxTemporalPlainTime(state.fields);state.phase="prototype";
        }
        if(state.phase==="prototype") {
          const target=context?.newTarget ?? constructor;
          const selected=await sandboxGetProperty(target,"prototype",target,budget,context,undefined,state.property ??= {phase:"init"});
          state.prototype=selected!==null && typeof selected==="object"?selected:getFunctionRealmPrototype(target,"Temporal.PlainTime",prototype);
          delete state.property;state.phase="install";
        }
        setSandboxPrototype(state.result as object,state.prototype as object,budget,true,state.lookup ??= {});
        createDataCheckpoint(budget,context)(state.result!,0,true);
        return state.result!;
      } catch (error) {
        if (frame?.state === state && state.phase === "install" && isFatalSandboxError(error) && error.budget === "dataSize")
          resumableBudgetErrors.add(error);
        throw error;
      } finally {release();}
    }
  });
  reflectionMethods.set(constructor,"Temporal.PlainTime.create");
  Object.defineProperty(materializeFunctionProperties(constructor), "prototype", { value: prototype, writable: false });
  Object.defineProperties(prototype, {
    constructor: { value: constructor, writable: true, configurable: true },
    [Symbol.toStringTag]: { value: "Temporal.PlainTime", configurable: true }
  });
  const getters: SandboxClosure[] = [];
  const valueOf = createSandboxClosure({ guest: true, sandbox: true, name: "valueOf", length: 0,
    call: () => { throw new TypeError("Use Temporal.PlainTime.compare() or equals() instead of implicit conversion."); }
  });
  Object.defineProperty(prototype, "valueOf", { value: valueOf, writable: true, configurable: true });
  const toJSON = createSandboxClosure({ guest: true, sandbox: true, name: "toJSON", length: 0,
    call: (_args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalPlainTimeFields(context?.thisValue);
      return formatTemporalPlainTime(fields, undefined, budget, context);
    }
  });
  reflectionMethods.set(toJSON, "Temporal.PlainTime.toJSON");
  Object.defineProperty(prototype, "toJSON", { value: toJSON, writable: true, configurable: true });
  const toString = createSandboxClosure({ guest: true, sandbox: true, name: "toString", length: 0,
    call: ([options], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      return formatTemporalPlainTime(temporalPlainTimeFields(context?.thisValue), options, budget, context);
    }
  });
  reflectionMethods.set(toString, "Temporal.PlainTime.toString");
  Object.defineProperty(prototype, "toString", { value: toString, writable: true, configurable: true });
  const toLocaleString = createSandboxClosure({ guest: true, sandbox: true, name: "toLocaleString", length: 0,
    call: (args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      return formatTemporalPlainTimeLocale(temporalPlainTimeFields(context?.thisValue), args, budget, context);
    }
  });
  reflectionMethods.set(toLocaleString,"Temporal.PlainTime.toLocaleString");
  Object.defineProperty(prototype, "toLocaleString", { value: toLocaleString, writable: true, configurable: true });
  const round = createSandboxClosure({ guest: true, sandbox: true, name: "round", length: 1,
    call: async ([options], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalPlainTimeFields(context?.thisValue), frame = context?.reflectionFrame;
      const state = (frame?.state ?? {phase: "options", index: 0, normalized: Object.create(null)}) as PlainTimeRoundState;
      if (frame !== undefined) frame.state = state;
      const release = retainValues(budget, () => [options, state]);
      try {
        if (state.phase === "options") {
          state.result = await roundTemporalPlainTime(fields, options, budget, context, state);
          state.phase = "install";
        }
        setSandboxPrototype(state.result as object, prototype, budget, true, state.lookup ??= {});
        createDataCheckpoint(budget, context)(state.result!, 0, true);
        return state.result!;
      } catch (error) {
        if (frame?.state === state && state.phase === "install" && isFatalSandboxError(error) && error.budget === "dataSize")
          resumableBudgetErrors.add(error);
        throw error;
      } finally {release();}
    }
  });
  reflectionMethods.set(round, "Temporal.PlainTime.round");
  Object.defineProperty(prototype, "round", { value: round, writable: true, configurable: true });
  const withMethod = createSandboxClosure({ guest: true, sandbox: true, name: "with", length: 1,
    call: async ([input, options], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalPlainTimeFields(context?.thisValue);
      const updated = await readTemporalPlainTime(input, options, budget, context, fields);
      const frame = context?.reflectionFrame?.operation === "Temporal.PlainTime.with" ? context.reflectionFrame : undefined;
      const state = frame?.state as unknown as TemporalInputState | undefined;
      const result = (state?.result ?? createSandboxTemporalPlainTime(updated)) as ReturnType<typeof createSandboxTemporalPlainTime>;
      if (state !== undefined) state.result = result;
      try {
        setSandboxPrototype(result, prototype, budget, true, state === undefined ? undefined : state.lookup ??= {});
        createDataCheckpoint(budget, context)(result, 0, true);
        return result;
      } catch (error) {
        if (state?.result === result && isFatalSandboxError(error) && error.budget === "dataSize")
          resumableBudgetErrors.add(error);
        throw error;
      }
    }
  });
  reflectionMethods.set(withMethod, "Temporal.PlainTime.with");
  Object.defineProperty(prototype, "with", { value: withMethod, writable: true, configurable: true });
  const arithmetic: SandboxClosure[] = [];
  for (const name of ["until", "since"] as const) {
    const method = createSandboxClosure({ guest: true, sandbox: true, name, length: 1,
      call: async ([other, options], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const fields = temporalPlainTimeFields(context?.thisValue);
        const frame = context?.reflectionFrame;
        const state = (frame?.state ?? {phase: "input", input: {phase: "init", index: 0, cursor: 0, normalized: Object.create(null)}, index: 0, normalized: Object.create(null)}) as TemporalDifferenceOptionsState & {
          phase: "input" | "options" | "install"; input: TemporalInputState<TemporalPlainTimeFields>;
          result?: SandboxValue; lookup?: {value?: SandboxValue; depth?: number};
        };
        if (frame !== undefined) frame.state = state as unknown as SandboxValue;
        const release = retainValues(budget, () => [fields, other, options, state]);
        try {
          if (state.phase === "input") {
            await readTemporalPlainTime(other, undefined, budget, context, undefined, state.input);
            state.phase = "options";
          }
          if (state.phase === "options") {
            const normalized = await readTemporalDifferenceOptions(options, budget, context, state);
            const duration = Backend.PlainTime.from(fields)[name](state.input.fields!, normalized);
            state.result = createSandboxTemporalDuration(Object.fromEntries(temporalDurationFieldNames.map(field => [field, duration[field]])));
            state.phase = "install";
          }
          setSandboxPrototype(state.result as object, durationPrototype, budget, true, state.lookup ??= {});
          createDataCheckpoint(budget, context)(state.result!, 0, true);
          return state.result!;
        } catch (error) {
          if (frame?.state === state && state.phase === "install" && isFatalSandboxError(error) && error.budget === "dataSize")
            resumableBudgetErrors.add(error);
          throw error;
        } finally { release(); }
      }
    });
    reflectionMethods.set(method, `Temporal.PlainTime.${name}`);
    Object.defineProperty(prototype, name, { value: method, writable: true, configurable: true });
    arithmetic.push(method);
  }
  for (const name of ["add", "subtract"] as const) {
    const method = createSandboxClosure({ guest: true, sandbox: true, name, length: 1,
      call: async ([input], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const fields = temporalPlainTimeFields(context?.thisValue);
        const frame = context?.reflectionFrame;
        const state = (frame?.state ?? {phase: "duration", input: {phase: "input", index: 0, cursor: 0, fields: Object.create(null)}}) as {
          phase: "duration" | "install"; input: TemporalDurationInputState; result?: SandboxValue; lookup?: {value?: SandboxValue; depth?: number};
        };
        if (frame !== undefined) frame.state = state as unknown as SandboxValue;
        const release = retainValues(budget, () => [fields, input, state]);
        try {
          if (state.phase === "duration") {
            const duration = await readTemporalDuration(input, budget, context, state.input);
            const time = Backend.PlainTime.from(fields)[name](duration);
            state.result = createSandboxTemporalPlainTime(Object.fromEntries(temporalPlainTimeFieldNames.map(field => [field, time[field]])));
            state.phase = "install";
          }
          setSandboxPrototype(state.result as object, prototype, budget, true, state.lookup ??= {});
          createDataCheckpoint(budget, context)(state.result!, 0, true);
          return state.result!;
        } catch (error) {
          if (frame?.state === state && state.phase === "install" && isFatalSandboxError(error) && error.budget === "dataSize")
            resumableBudgetErrors.add(error);
          throw error;
        } finally { release(); }
      }
    });
    reflectionMethods.set(method, name === "add" ? "Temporal.PlainTime.add" : "Temporal.PlainTime.subtract");
    Object.defineProperty(prototype, name, { value: method, writable: true, configurable: true });
    arithmetic.push(method);
  }
  const from = createSandboxClosure({ guest: true, sandbox: true, name: "from", length: 1,
    call: async ([input, options], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = await readTemporalPlainTime(input, options, budget, context);
      const frame = context?.reflectionFrame?.operation === "Temporal.PlainTime.from" ? context.reflectionFrame : undefined;
      const state = frame?.state as unknown as TemporalInputState | undefined;
      const result = (state?.result ?? createSandboxTemporalPlainTime(fields)) as ReturnType<typeof createSandboxTemporalPlainTime>;
      if (state !== undefined) state.result = result;
      try {
        setSandboxPrototype(result, prototype, budget, true, state === undefined ? undefined : state.lookup ??= {});
        createDataCheckpoint(budget, context)(result, 0, true);
        return result;
      } catch (error) {
        if (state?.result === result && isFatalSandboxError(error) && error.budget === "dataSize")
          resumableBudgetErrors.add(error);
        throw error;
      }
    }
  });
  reflectionMethods.set(from, "Temporal.PlainTime.from");
  const compare = createSandboxClosure({ guest: true, sandbox: true, name: "compare", length: 2,
    call: async ([one, two], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const frame = context?.reflectionFrame;
      const state = (frame?.state ?? {phase: "first", input: {phase: "init", index: 0, cursor: 0, normalized: Object.create(null)}}) as {
        phase: "first" | "second"; input: TemporalInputState<TemporalPlainTimeFields>; first?: TemporalPlainTimeFields;
      };
      if (frame !== undefined) frame.state = state as unknown as SandboxValue;
      const release = retainValues(budget, () => [one, two, state]);
      try {
        if (state.phase === "first") {
          state.first = await readTemporalPlainTime(one, undefined, budget, context, undefined, state.input);
          state.input = {phase: "init", index: 0, cursor: 0, normalized: Object.create(null)};
          state.phase = "second";
        }
        const second = await readTemporalPlainTime(two, undefined, budget, context, undefined, state.input);
        return Backend.PlainTime.compare(state.first!, second);
      } finally { release(); }
    }
  });
  reflectionMethods.set(compare, "Temporal.PlainTime.compare");
  const equals = createSandboxClosure({ guest: true, sandbox: true, name: "equals", length: 1,
    call: async ([input], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalPlainTimeFields(context?.thisValue);
      const release = retainValues(budget, () => [fields, input]);
      try {
        const other = await readTemporalPlainTime(input, undefined, budget, context);
        return temporalPlainTimeFieldNames.every(name => fields[name] === other[name]);
      } finally { release(); }
    }
  });
  reflectionMethods.set(equals, "Temporal.PlainTime.equals");
  Object.defineProperties(materializeFunctionProperties(constructor), {
    from: { value: from, writable: true, configurable: true },
    compare: { value: compare, writable: true, configurable: true }
  });
  Object.defineProperty(prototype, "equals", { value: equals, writable: true, configurable: true });
  for (const name of temporalPlainTimeFieldNames) {
    const getter = createSandboxClosure({ guest: true, sandbox: true, name: `get ${name}`, length: 0,
      call: (_args, context) => temporalPlainTimeFields(context?.thisValue)[name]
    });
    Object.defineProperty(prototype, name, { get: accessorAdapter(getter, "get"), configurable: true });
    getters.push(getter);
  }
  setSandboxPrototype(prototype, getSandboxPrototype(Object.create(null), realmBudget));
  registerRealmPrototype(realmBudget, "Temporal.PlainTime", prototype);
  for (const fn of [constructor, from, compare, equals, valueOf, toJSON, toString, toLocaleString, round, withMethod, ...getters, ...arithmetic]) registerIntrinsicFunction(realmBudget, fn);
  registerIntrinsicObject(realmBudget, prototype);
  return constructor;
}
