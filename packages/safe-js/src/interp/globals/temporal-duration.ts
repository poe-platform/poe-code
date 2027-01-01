import {formatDurationValue,type DurationFormattingState} from "../intl-duration-format-call.js";
import {isFatalSandboxError, resumableBudgetErrors, type Budget} from "../budget.js";
import {reflectionMethods} from "../reflection-frame.js";
import { Temporal as TemporalBackend } from "../../intl-data/dist/temporal-engine.js";
import { accessorAdapter } from "../accessors.js";
import { createDataCheckpoint } from "../data-checkpoint.js";
import { getFunctionRealmPrototype, registerRealmPrototype } from "../function-realm.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import { createIntrinsicObject, getSandboxPrototype, materializeFunctionProperties, registerIntrinsicFunction, registerIntrinsicObject, setSandboxPrototype } from "../object-model.js";
import { retainValues } from "../resources.js";
import type {PropertyOperationState} from "../property-operation-state.js";
import { sandboxNumber, type PrimitiveConversionState } from "../string-coercion.js";
import { createSandboxTemporalDuration, temporalDurationFieldNames, temporalDurationFields } from "../temporal-duration.js";
import { createSandboxClosure, type SandboxClosure, type SandboxValue } from "../values.js";
import { readTemporalDuration, readTemporalPartialDuration, type TemporalDurationInputState } from "./temporal-duration-input.js";
import { formatTemporalDuration } from "./temporal-duration-format.js";
import { canonicalizeGuestLocales, type LocaleListState } from "../intl-options.js";
import { readDurationOptions, type DurationOptionsState } from "../intl-duration-options.js";
import type { DurationSettings } from "../intl-durationformat.js";
import { totalTemporalDuration } from "./temporal-duration-total.js";
import { readTemporalRelativeTo } from "./temporal-relative-to.js";
import { roundTemporalDuration } from "./temporal-duration-round.js";
import type { TemporalFieldState, TemporalInputState } from "./temporal-input-state.js";

export function createTemporalDurationConstructor(realmBudget: Budget): SandboxClosure {
  const prototype = createIntrinsicObject();
  const constructor: SandboxClosure = createSandboxClosure({
    guest: true, sandbox: true, name: "Duration", length: 0,
    call: () => { throw new TypeError("Temporal.Duration requires new."); },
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
          while(state.index<temporalDurationFieldNames.length) {
            const input=args[state.index];
            const number=input===undefined?0:await sandboxNumber(input,budget,context,false,
              state.conversion ??= {phase:"exotic-get",index:0,hook:undefined});
            if(!Number.isInteger(number))throw new RangeError("Duration fields must be finite integers.");
            state.fields[temporalDurationFieldNames[state.index]!]=number===0?0:number;
            delete state.conversion;state.index++;
          }
          state.result=createSandboxTemporalDuration(state.fields);state.phase="prototype";
        }
        if(state.phase==="prototype") {
          const target=context?.newTarget ?? constructor;
          const selected=await sandboxGetProperty(target,"prototype",target,budget,context,undefined,state.property ??= {phase:"init"});
          state.prototype=selected!==null && typeof selected==="object"?selected:getFunctionRealmPrototype(target,"Temporal.Duration",prototype);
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
  reflectionMethods.set(constructor,"Temporal.Duration.create");
  Object.defineProperty(materializeFunctionProperties(constructor), "prototype", { value: prototype, writable: false });
  Object.defineProperties(prototype, {
    constructor: { value: constructor, writable: true, configurable: true },
    [Symbol.toStringTag]: { value: "Temporal.Duration", configurable: true }
  });
  const getters: SandboxClosure[] = [];
  const methods: SandboxClosure[] = [];
  const compare = createSandboxClosure({ guest: true, sandbox: true, name: "compare", length: 2,
    call: async ([one, two, options], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const frame = context?.reflectionFrame;
      const state = (frame === undefined ? {phase: "first"} : frame.state ??= {phase: "first"}) as {
        phase: string; first?: SandboxValue; second?: SandboxValue; duration?: TemporalDurationInputState;
        current?: SandboxValue; field?: TemporalFieldState; input?: TemporalInputState;
      };
      const release = retainValues(budget, () => [one, two, options, state as unknown as SandboxValue]);
      try {
        while (state.phase === "first" || state.phase === "second") {
          const duration = await readTemporalDuration(state.phase === "first" ? one : two, budget, context,
            state.duration ??= {phase: "input", index: 0, cursor: 0, fields: Object.create(null)});
          state[state.phase] = createSandboxTemporalDuration(Object.fromEntries(temporalDurationFieldNames.map(name => [name, duration[name]])));
          delete state.duration;
          state.phase = state.phase === "first" ? "second" : "relative-get";
        }
        if (state.phase === "relative-get") {
          if (options !== undefined && (options === null || typeof options !== "object"))
            throw new TypeError("Duration compare options must be an object.");
          const field = state.field ??= {phase: "get", cursor: 0};
          state.current = options === undefined ? undefined
            : await sandboxGetProperty(options, "relativeTo", options, budget, context, undefined, field.property ??= {phase: "init"});
          delete state.field;
          state.phase = "relative";
        }
        const relativeTo = await readTemporalRelativeTo(state.current, budget, context,
          state.input ??= {phase: "input", index: 0, cursor: 0, normalized: Object.create(null)});
        return TemporalBackend.Duration.compare(temporalDurationFields(state.first), temporalDurationFields(state.second), { relativeTo });
      } catch (error) {
        if (frame !== undefined && isFatalSandboxError(error)) resumableBudgetErrors.add(error);
        throw error;
      } finally { release(); }
    }
  });
  reflectionMethods.set(compare, "Temporal.Duration.compare");
  Object.defineProperty(materializeFunctionProperties(constructor), "compare", { value: compare, writable: true, configurable: true });
  methods.push(compare);
  const total = createSandboxClosure({ guest: true, sandbox: true, name: "total", length: 1,
    call: ([options], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      return totalTemporalDuration(temporalDurationFields(context?.thisValue), options, budget, context);
    }
  });
  reflectionMethods.set(total, "Temporal.Duration.total");
  Object.defineProperty(prototype, "total", { value: total, writable: true, configurable: true });
  methods.push(total);
  const round = createSandboxClosure({ guest: true, sandbox: true, name: "round", length: 1,
    call: async ([options], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalDurationFields(context?.thisValue), frame = context?.reflectionFrame;
      try {
        const result = await roundTemporalDuration(fields, options, budget, context);
        const progress = frame?.state as {lookup?: {value?: SandboxValue; depth?: number}} | undefined;
        setSandboxPrototype(result, prototype, budget, true, progress === undefined ? undefined : progress.lookup ??= {});
        if (progress !== undefined) delete progress.lookup;
        createDataCheckpoint(budget, context)(result, 0, true);
        return result;
      } catch (error) {
        if (frame !== undefined && isFatalSandboxError(error)) resumableBudgetErrors.add(error);
        throw error;
      }
    }
  });
  reflectionMethods.set(round, "Temporal.Duration.round");
  Object.defineProperty(prototype, "round", { value: round, writable: true, configurable: true });
  methods.push(round);
  const toLocaleString = createSandboxClosure({ guest: true, sandbox: true, name: "toLocaleString", length: 0,
    call: async ([input, options], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalDurationFields(context?.thisValue);
      const frame=context?.reflectionFrame;
      const state=(frame?.state ?? {phase:"locales",index:0}) as DurationFormattingState & {
        locales?:LocaleListState; options?:DurationOptionsState; settings?:DurationSettings;
      };
      if(frame!==undefined)frame.state=state;
      const release=retainValues(budget,()=>[fields,input,options,state]);
      try {
        if(state.phase==="locales") {
          await canonicalizeGuestLocales(input,budget,context,state.locales ??= {phase:"init",locales:[],length:0,index:0,cursor:0});
          state.phase="options";
        }
        if(state.phase==="options") {
          state.settings=await readDurationOptions(options,state.locales!.locales,budget,context,
            state.options ??= {phase:"init",index:0,converted:{},units:{},previous:""});
          delete state.options;delete state.locales;state.phase="format";
        }
        return formatDurationValue(state.settings!,fields,false,budget,context,state);
      } finally { release(); }
    }
  });
  reflectionMethods.set(toLocaleString,"Temporal.Duration.toLocaleString");
  Object.defineProperty(prototype, "toLocaleString", { value: toLocaleString, writable: true, configurable: true });
  methods.push(toLocaleString);
  for (const name of ["toString", "toJSON"] as const) {
    const method = createSandboxClosure({ guest: true, sandbox: true, name, length: 0,
      call: ([options], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        return formatTemporalDuration(temporalDurationFields(context?.thisValue),
        name === "toJSON" ? undefined : options, budget, context);
      }
    });
    Object.defineProperty(prototype, name, { value: method, writable: true, configurable: true });
    methods.push(method);
  }
  for (const name of ["add", "subtract"] as const) {
    const method = createSandboxClosure({ guest: true, sandbox: true, name, length: 1,
      call: async ([input], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const fields = temporalDurationFields(context?.thisValue);
        const frame = context?.reflectionFrame;
        const state = (frame?.state ?? {phase: "duration", input: {phase: "input", index: 0, cursor: 0, fields: Object.create(null)}}) as {
          phase: "duration" | "install"; input: TemporalDurationInputState; result?: SandboxValue; lookup?: {value?: SandboxValue; depth?: number};
        };
        if (frame !== undefined) frame.state = state as unknown as SandboxValue;
        const release = retainValues(budget, () => [fields, input, state]);
        try {
          if (state.phase === "duration") {
            const other = await readTemporalDuration(input, budget, context, state.input);
            const duration = TemporalBackend.Duration.from(fields)[name](other);
            state.result = createSandboxTemporalDuration(Object.fromEntries(temporalDurationFieldNames.map(field => [field, duration[field]])));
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
    reflectionMethods.set(method, `Temporal.Duration.${name}`);
    Object.defineProperty(prototype, name, { value: method, writable: true, configurable: true });
    methods.push(method);
  }
  const withMethod = createSandboxClosure({ guest: true, sandbox: true, name: "with", length: 1,
    call: async ([input], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalDurationFields(context?.thisValue);
      const frame = context?.reflectionFrame?.operation === "Temporal.Duration.with" ? context.reflectionFrame : undefined;
      let state = frame?.state as unknown as TemporalDurationInputState | undefined;
      let result = state?.result;
      if (result === undefined) {
        const partial = await readTemporalPartialDuration(input, budget, context);
        result = createSandboxTemporalDuration({ ...fields, ...partial });
        state = frame?.state as unknown as TemporalDurationInputState | undefined;
        if (state !== undefined) state.result = result;
      }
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
  reflectionMethods.set(withMethod, "Temporal.Duration.with");
  Object.defineProperty(prototype, "with", { value: withMethod, writable: true, configurable: true });
  const from = createSandboxClosure({ guest: true, sandbox: true, name: "from", length: 1,
    call: async ([input], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const frame = context?.reflectionFrame?.operation === "Temporal.Duration.from" ? context.reflectionFrame : undefined;
      let state = frame?.state as unknown as TemporalDurationInputState | undefined;
      let result = state?.result;
      if (result === undefined) {
        const duration = await readTemporalDuration(input, budget, context);
        result = createSandboxTemporalDuration(Object.fromEntries(temporalDurationFieldNames.map(name => [name, duration[name]])));
        state = frame?.state as unknown as TemporalDurationInputState | undefined;
        if (state !== undefined) state.result = result;
      }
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
  reflectionMethods.set(from, "Temporal.Duration.from");
  Object.defineProperty(materializeFunctionProperties(constructor), "from", { value: from, writable: true, configurable: true });
  for (const name of ["negated", "abs"] as const) {
    const method = createSandboxClosure({ guest: true, sandbox: true, name, length: 0,
      call: (_args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const fields = temporalDurationFields(context?.thisValue);
        const result = createSandboxTemporalDuration(Object.fromEntries(temporalDurationFieldNames.map(field =>
          [field, name === "negated" ? -fields[field] : Math.abs(fields[field])])));
        setSandboxPrototype(result, prototype, budget);
        createDataCheckpoint(budget, context)(result, 0, true);
        return result;
      }
    });
    Object.defineProperty(prototype, name, { value: method, writable: true, configurable: true });
    methods.push(method);
  }
  const valueOf = createSandboxClosure({ guest: true, sandbox: true, name: "valueOf", length: 0,
    call: () => { throw new TypeError("Temporal Duration cannot be converted to a primitive value."); }
  });
  Object.defineProperty(prototype, "valueOf", { value: valueOf, writable: true, configurable: true });
  for (const name of [...temporalDurationFieldNames, "sign", "blank"] as const) {
    const getter = createSandboxClosure({ guest: true, sandbox: true, name: `get ${name}`, length: 0,
      call: (_args, context) => {
        const fields = temporalDurationFields(context?.thisValue);
        if (name !== "sign" && name !== "blank") return fields[name];
        const sign = Math.sign(Object.values(fields).find(value => value !== 0) ?? 0);
        return name === "sign" ? sign : sign === 0;
      }
    });
    Object.defineProperty(prototype, name, { get: accessorAdapter(getter, "get"), configurable: true });
    getters.push(getter);
  }
  setSandboxPrototype(prototype, getSandboxPrototype(Object.create(null), realmBudget));
  registerRealmPrototype(realmBudget, "Temporal.Duration", prototype);
  for (const fn of [constructor, from, withMethod, valueOf, ...getters, ...methods]) registerIntrinsicFunction(realmBudget, fn);
  registerIntrinsicObject(realmBudget, prototype);
  return constructor;
}
