import {reflectionMethods, type ReflectionOperation} from "../reflection-frame.js";
import {retainValues} from "../resources.js";
import {createNativeStringFrame, nativeStringMethods} from "../native-string-frame.js";
import type { HostCallJournal } from "../host-call.js";
import {isFatalSandboxError, resumableBudgetErrors, type Budget} from "../budget.js";
import type {PropertyOperationState} from "../property-operation-state.js";
import { createDataCheckpoint } from "../data-checkpoint.js";
import { createSandboxTemporalInstant } from "../temporal-instant.js";
import { getFunctionRealmPrototype } from "../function-realm.js";
import { formatDateLocale } from "../date-locale.js";
import { objectToPrimitive, sandboxNumber } from "../string-coercion.js";
import { createSandboxBox } from "../boxed.js";
import { invokeBuiltinClosure } from "../builtin-call.js";
import { createIntrinsicObject, getSandboxPropertyDescriptor, installDatePrototype, materializeFunctionProperties, setSandboxPrototype } from "../object-model.js";
import { readPropertyDescriptor } from "../accessors.js";
import type { RunClock } from "../../run.js";
import {
  createSandboxDate,
  dateFromParts,
  dateMethods,
  dateString,
  dateTime,
  isSandboxDate,
  parseDate
} from "../date.js";
import { declareHostOperation, wrapCallerInjectedBindings } from "../host-bridge.js";
import { allocateProducedSandboxValue, createSandboxClosure, isSandboxClosure, type SandboxCallContext, type SandboxClosure, type SandboxValue } from "../values.js";
import type { ConsoleJsonGlobalsOptions } from "./console-json.js";

const journalClocks = new WeakMap<HostCallJournal, SandboxClosure>();

export function createDateGlobal(
  options: ConsoleJsonGlobalsOptions & { clock?: RunClock }
): SandboxClosure {
  const validateClockTime = (value: unknown): number => {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || Math.abs(value) > 8.64e15)
      throw new TypeError("Date clock must return a finite integer epoch within the Date range.");
    return value;
  };
  const readNow = declareHostOperation(
    () => {
      options.budget.visitNode();
      const value = options.clock?.now === undefined ? Date.now() : options.clock.now();
      return validateClockTime(value);
    },
    "re-issue",
    {
      onReplay: (_args, outcome) => {
        if (outcome.status === "fulfilled") {
          const time = validateClockTime(outcome.value);
          options.clock?.restore?.({ next: time + 1 });
        }
      }
    }
  );
  const clock = (options.hostCalls === undefined ? undefined : journalClocks.get(options.hostCalls)) ??
    wrapCallerInjectedBindings({ now: readNow }, { ...options, moduleId: "<Date>" }).now as SandboxClosure;
  if (options.hostCalls !== undefined) journalClocks.set(options.hostCalls, clock);
  const prototype = createIntrinsicObject();
  const constructor = createSandboxClosure({
    guest: true,
    sandbox: true,
    name: "Date",
    length: 7,
    call: async (_args, context) => {
      const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
      const frame = context?.reflectionFrame;
      const state = (frame === undefined ? {phase: "clock"} : frame.state ??= {phase: "clock"}) as {phase: string; text?: string};
      state.text ??= dateString(createSandboxDate(Number(await clock.call([], context))));
      try {return budget.allocateString(state.text);}
      catch (error) {
        if (frame !== undefined && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
        throw error;
      }
    },
    construct: async (args, context) => {
      const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
      const frame = context?.reflectionFrame;
      const state = (frame === undefined ? {phase: "time", index: 0} : frame.state ??= {phase: "time", index: 0}) as {
        phase: string; index: number; time?: number; value?: string; parts?: number[];
        prototype?: SandboxValue; result?: Date; property?: PropertyOperationState;
        lookup?: {value?: SandboxValue; depth?: number};
      };
      const release = retainValues(budget, () => [state.value, state.prototype, state.result, ...(state.parts ?? []), state.property]);
      try {
        if (state.phase === "time") {
          if (args.length === 0) state.time = Number(await clock.call([], context));
          else if (args.length > 1) {
            state.parts ??= [];
            state.time = await coerceDateParts(args, false, budget, context);
            delete state.parts;
          } else if (isSandboxDate(args[0])) state.time = dateTime(args[0]);
          else {
            const input = args[0];
            const primitive = input !== null && typeof input === "object"
              ? await objectToPrimitive(input, budget, context, new Set(), "default", false,
                frame === undefined ? undefined : frame.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : input;
            if (typeof primitive === "string") state.value = primitive;
            else state.time = await sandboxNumber(primitive, budget, context);
          }
          if (frame !== undefined) delete frame.conversion;
          state.phase = state.value === undefined ? "prototype" : "parse";
        }
        if (state.phase === "parse") {
          state.time = parseDate(state.value, budget, state);
          delete state.value;
          state.index = 0;
          state.phase = "prototype";
        }
        if (state.phase === "prototype") {
          const newTarget = context?.newTarget;
          const selected = newTarget === undefined || newTarget === constructor ? prototype
            : context?.getProperty !== undefined ? await context.getProperty(newTarget, "prototype", context.sourceReference, state.property ??= {phase: "init"})
            : await readPropertyDescriptor(getSandboxPropertyDescriptor(newTarget, "prototype", budget) ?? {value: undefined}, newTarget, context);
          state.prototype = typeof selected === "object" && selected !== null ? selected
            : getFunctionRealmPrototype(newTarget, "Date", prototype);
          delete state.property;
          budget.chargeDataUsage(9);
          state.result = createSandboxDate(state.time!);
          state.phase = "install";
        }
        setSandboxPrototype(state.result!, state.prototype as object, budget, true, state.lookup ??= {});
        return state.result!;
      } finally {release();}
    }
  });
  reflectionMethods.set(constructor, "Date.create");
  const staticProperties = {
    now: createSandboxClosure({
      guest: true,
      sandbox: true,
      name: "now",
      length: 0,
      retainedValues: () => [clock],
      // Date.now ignores arguments; none may enter the host copy boundary.
      call: (_args, context) => clock.call([], context)
    }),
    prototype,
    parse: createSandboxClosure({
      guest: true,
      sandbox: true,
      name: "parse",
      length: 1,
      call: async ([value], context) => {
        const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
        const frame = context?.reflectionFrame;
        const state = (frame === undefined ? {phase: "convert", index: 0} : frame.state ??= {phase: "convert", index: 0}) as {
          phase: string; index: number; value?: string;
        };
        const release = retainValues(budget, () => [state.value]);
        try {
          if (state.phase === "convert") {
            const primitive = value !== null && typeof value === "object"
              ? await objectToPrimitive(value, budget, context, new Set(), "string", false,
                frame === undefined ? undefined : frame.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : value;
            if (typeof primitive === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
            if (typeof primitive === "function") throw new TypeError("Expected a sandbox value.");
            state.value = String(primitive);
            if (frame !== undefined) delete frame.conversion;
            state.phase = "admit";
          }
          if (state.phase === "admit") {
            try {budget.allocateString(state.value!);}
            catch (error) {
              if (frame !== undefined && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
              throw error;
            }
            state.phase = "parse";
          }
          return parseDate(state.value, budget, state);
        } finally {release();}
      }
    }),
    UTC: createSandboxClosure({
      guest: true,
      sandbox: true,
      name: "UTC",
      length: 7,
      call: (args, context) => {
        const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
        return coerceDateParts(args, true, budget, context);
      }
    })
  };
  reflectionMethods.set(staticProperties.now, "Date.now");
  reflectionMethods.set(staticProperties.parse, "Date.parse");
  reflectionMethods.set(staticProperties.UTC, "Date.UTC");
  const methods = new Map<PropertyKey, SandboxClosure>();
  for (const [name, method] of dateMethods) {
    const closure = createSandboxClosure({
      guest: true,
      sandbox: true,
      name,
      length: method.length,
      call: (args, context) => {
        const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
        const receiver = context?.thisValue;
        if (name === "toJSON") return dateToJSON(receiver, budget, context);
        if (!isSandboxDate(receiver))
          throw new TypeError(`Date#${name} requires a Date receiver.`);
        // Bounded native reads are already charged at their call site.
        if (name.startsWith("toLocale")) return formatDateLocale(name, dateTime(receiver), args, budget, context);
        if (name.startsWith("set")) return coerceDateSetter(name, receiver, args, budget, context);
        const frame = context?.reflectionFrame;
        const saved = frame?.state as {text: string} | undefined;
        const value = saved?.text ?? method.invoke(receiver, args);
        if (typeof value !== "string") return value as SandboxValue;
        if (frame !== undefined) frame.state ??= {text: value};
        try {return budget.allocateString(value);}
        catch (error) {
          if (frame !== undefined && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
          throw error;
        }
      }
    });
    methods.set(name, closure);
    if (name.startsWith("set") || name.startsWith("to")) reflectionMethods.set(closure, `Date.${name}` as ReflectionOperation);
  }
  methods.set("toGMTString", methods.get("toUTCString")!);
  const toTemporalInstant = createSandboxClosure({
    guest: true, sandbox: true, name: "toTemporalInstant", length: 0,
    call: (_args, context) => {
      const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
      const receiver = context?.thisValue;
      if (!isSandboxDate(receiver)) throw new TypeError("Date#toTemporalInstant requires a Date receiver.");
      const frame = context?.reflectionFrame;
      const state = (frame?.state ?? {}) as {result?: SandboxValue; lookup?: {value?: SandboxValue; depth?: number}};
      if (frame !== undefined) frame.state = state;
      const release = retainValues(budget, () => [state]);
      try {
        state.result ??= createSandboxTemporalInstant(BigInt(dateTime(receiver)) * 1000000n);
        setSandboxPrototype(state.result as object, getFunctionRealmPrototype(toTemporalInstant, "Temporal.Instant", null), budget, true, state.lookup ??= {});
        createDataCheckpoint(budget, context)(state.result, 0, true);
        return state.result;
      } catch (error) {
        if (frame?.state === state && state.result !== undefined && isFatalSandboxError(error) && error.budget === "dataSize")
          resumableBudgetErrors.add(error);
        throw error;
      } finally {release();}
    }
  });
  reflectionMethods.set(toTemporalInstant, "Date.toTemporalInstant");
  methods.set("toTemporalInstant", toTemporalInstant);
  methods.set(Symbol.toPrimitive, createSandboxClosure({
    guest: true,
    sandbox: true,
    name: "[Symbol.toPrimitive]",
    length: 1,
    call: ([hint], context) => {
      const budget = options.budget.forExecution(context?.execution?.budget ?? options.budget);
      const receiver = context?.thisValue;
      if (receiver === null || typeof receiver !== "object") throw new TypeError("Date primitive conversion requires an object receiver.");
      if (hint !== "string" && hint !== "default" && hint !== "number") throw new TypeError("Invalid Date primitive conversion hint.");
      const state = context?.nativeStringFrame ?? createNativeStringFrame("date-to-primitive", receiver);
      state.phase = "conversion";
      return objectToPrimitive(receiver, budget, context, new Set(), hint === "number" ? "number" : "string", true,
        state.conversion ??= {phase: "ordinary-get", index: 0, hook: undefined});
    }
  }));
  nativeStringMethods.set(methods.get(Symbol.toPrimitive)!, "date-to-primitive");
  const properties = materializeFunctionProperties(constructor);
  for (const [key, value] of Object.entries(staticProperties))
    Object.defineProperty(properties, key, { value, writable: key !== "prototype", configurable: key !== "prototype" });
  Object.defineProperty(prototype, "constructor", { value: constructor, writable: true, configurable: true });
  for (const [key, value] of methods)
    Object.defineProperty(prototype, key, { value, writable: key !== Symbol.toPrimitive, configurable: true });
  installDatePrototype(options.budget, prototype, constructor);
  return constructor;
}

async function coerceDateParts(args: readonly SandboxValue[], utc: boolean, budget: Budget, context?: SandboxCallContext): Promise<number> {
  const frame = context?.reflectionFrame;
  const state = (frame === undefined ? {parts: []} : frame.state ??= {parts: []}) as {parts: number[]};
  const release = retainValues(budget, () => state.parts);
  try {
    while (state.parts.length < Math.min(args.length, 7)) {
      state.parts.push(await sandboxNumber(args[state.parts.length], budget, context, false,
        frame === undefined ? undefined : frame.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}));
      if (frame !== undefined) delete frame.conversion;
    }
    return dateFromParts(state.parts, utc);
  } finally {release();}
}

async function coerceDateSetter(name: string, receiver: Date, args: readonly SandboxValue[], budget: Budget, context?: SandboxCallContext): Promise<number> {
  const method = dateMethods.get(name)!;
  const frame = context?.reflectionFrame;
  const state = (frame === undefined ? {phase: "step", parts: []} : frame.state ??= {phase: "step", parts: []}) as {
    phase: string; time?: number; parts: number[];
  };
  const release = retainValues(budget, () => state.parts);
  try {
    if (state.phase === "step") {
      budget.visitNode();
      state.time = dateTime(receiver);
      state.phase = "convert";
    }
    while (state.parts.length < Math.min(args.length, method.length)) {
      state.parts.push(await sandboxNumber(args[state.parts.length], budget, context, false,
        frame === undefined ? undefined : frame.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}));
      if (frame !== undefined) delete frame.conversion;
    }
    // setTime replaces the entire epoch; component setters need the saved time.
    if (name === "setTime") return method.invoke(receiver, state.parts) as number;
    // Invalid component setters return without overwriting coercion side effects.
    if (Number.isNaN(state.time) && name !== "setYear" && !name.endsWith("FullYear")) return NaN;
    const result = method.invoke(createSandboxDate(state.time!), state.parts) as number;
    return dateMethods.get("setTime")!.invoke(receiver, [result]) as number;
  } finally {release();}
}

export async function dateToJSON(receiver: SandboxValue, budget: Budget, context?: SandboxCallContext): Promise<SandboxValue> {
  const frame = context?.reflectionFrame;
  let state = frame?.state as {phase: string; receiver: SandboxValue & object; method?: SandboxValue; property?: PropertyOperationState} | undefined;
  if (state === undefined) {
    if (receiver === null || receiver === undefined) throw new TypeError("Date JSON conversion requires a receiver.");
    if (typeof receiver === "number" || typeof receiver === "string" || typeof receiver === "boolean" || typeof receiver === "bigint" || typeof receiver === "symbol") {
      const box = createSandboxBox(receiver);
      allocateProducedSandboxValue(box, budget);
      receiver = box;
    }
    state = {phase: "convert", receiver};
    if (frame !== undefined) frame.state = state;
  }
  const release = retainValues(budget, () => [state.receiver, state.method, state.property]);
  try {
    if (state.phase === "convert") {
      const primitive = await objectToPrimitive(state.receiver, budget, context, new Set(), "number", false,
        frame === undefined ? undefined : frame.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
      if (frame !== undefined) delete frame.conversion;
      if (typeof primitive === "number" && !Number.isFinite(primitive)) return null;
      state.phase = "method";
    }
    if (state.phase === "method") {
      if (context?.getProperty !== undefined) state.method = await context.getProperty(state.receiver, "toISOString", context.sourceReference, state.property ??= {phase: "init"});
      else {
        const descriptor = getSandboxPropertyDescriptor(state.receiver, "toISOString", budget);
        state.method = descriptor === undefined ? undefined : await readPropertyDescriptor(descriptor, state.receiver, context);
      }
      if (!isSandboxClosure(state.method)) throw new TypeError("Date JSON conversion requires a callable toISOString.");
      delete state.property;
      state.phase = "call";
    }
    return await invokeBuiltinClosure(state.method as SandboxClosure, [], budget, context, state.receiver);
  } finally {release();}
}
