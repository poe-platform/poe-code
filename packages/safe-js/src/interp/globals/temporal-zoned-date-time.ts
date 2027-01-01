import type { PropertyOperationState } from "../property-operation-state.js";
import {createCalendarDateTimeFormat,needsCalendarFormatAtTime} from "../datetimeformat-calendar.js";
import {DateTimeFormat as CalendarDateTimeFormat} from "../../intl-data/dist/datetimeformat-engine.js";
import { formatTemporalLocale } from "./temporal-locale.js";
import { reflectionMethods } from "../reflection-frame.js";
import { readTemporalInputOption, type TemporalFieldState, type TemporalInputState } from "./temporal-input-state.js";
import { rejectNonIanaTimeZone } from "../time-zone-identifier.js";
import { Temporal as Backend } from "../../intl-data/dist/temporal-engine.js";
import {isFatalSandboxError, resumableBudgetErrors, type Budget} from "../budget.js";
import { accessorAdapter } from "../accessors.js";
import { createDataCheckpoint } from "../data-checkpoint.js";
import { getFunctionRealmPrototype, registerRealmPrototype } from "../function-realm.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import { createIntrinsicObject, getSandboxPrototype, materializeFunctionProperties, registerIntrinsicFunction, registerIntrinsicObject, setSandboxPrototype } from "../object-model.js";
import { retainValues } from "../resources.js";
import { objectToPrimitive, type PrimitiveConversionState } from "../string-coercion.js";
import { createSandboxTemporalZonedDateTime, isSandboxTemporalZonedDateTime, temporalZonedDateTimeFields, type TemporalZonedDateTimeFields } from "../temporal-zoned-date-time.js";
import { parseTemporalTimeZoneString } from "../temporal-time-zone-string.js";
import { createSandboxClosure, type SandboxClosure, type SandboxValue } from "../values.js";
import { budgetedBigInt } from "./bigint.js";
import { readTemporalZonedDateTime } from "./temporal-zoned-date-time-input.js";
import { readTemporalCalendarIdentifier } from "./temporal-calendar-identifier.js";
import { readTemporalStringOptions, type TemporalStringOptionsState } from "./temporal-string-options.js";
import { readTemporalPlainTime } from "./temporal-plain-time-input.js";
import { readTemporalDuration, type TemporalDurationInputState } from "./temporal-duration-input.js";
import { createSandboxTemporalDuration, temporalDurationFieldNames } from "../temporal-duration.js";
import { readTemporalRoundingOptions, type TemporalRoundingState } from "./temporal-rounding-options.js";
import { readTemporalDifferenceOptions, type TemporalDifferenceOptionsState } from "./temporal-difference-options.js";
import { createSandboxTemporalInstant } from "../temporal-instant.js";
import { createSandboxTemporalPlainDate, hostTemporalPlainDateFields } from "../temporal-plain-date.js";
import { createSandboxTemporalPlainTime, hostTemporalPlainTimeFields, type TemporalPlainTimeFields } from "../temporal-plain-time.js";
import { createSandboxTemporalPlainDateTime, hostTemporalPlainDateTimeFields } from "../temporal-plain-date-time.js";

export function createTemporalZonedDateTimeConstructor(realmBudget: Budget, instantPrototype: object, datePrototype: object, timePrototype: object, dateTimePrototype: object, durationPrototype: object, prototype = createIntrinsicObject()): SandboxClosure {
  const constructor: SandboxClosure = createSandboxClosure({
    guest: true, sandbox: true, name: "ZonedDateTime", length: 2,
    call: () => { throw new TypeError("Temporal.ZonedDateTime requires new."); },
    construct: async (args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const frame = context?.reflectionFrame;
      const state = (frame?.state ?? {phase: "value", index: 0}) as {
        phase: "value" | "cost" | "time-zone" | "calendar" | "prototype" | "install"; index: number; value?: SandboxValue;
        conversion?: PrimitiveConversionState; result?: SandboxValue; prototype?: SandboxValue;
        property?: PropertyOperationState; lookup?: {value?: SandboxValue; depth?: number};
        timeZone?: string;
      };
      if (frame !== undefined) frame.state = state;
      const release = retainValues(budget, () => [args, state]);
      try {
        if (state.phase === "value") {
          state.value = args[0] !== null && typeof args[0] === "object"
            ? await objectToPrimitive(args[0], budget, context, new Set(), "number", false,
              state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}) : args[0];
          delete state.conversion;
          state.phase = "cost";
        }
        if (state.phase === "cost") {
          state.value = budgetedBigInt(state.value, budget, false, state);
          new Backend.Instant(state.value as bigint);
          state.index = 0;
          state.phase = "time-zone";
        }
        if (state.phase === "time-zone") {
          const timeZone = args[1];
          if (typeof timeZone !== "string") throw new TypeError("ZonedDateTime time zone must be a string.");
          while (state.index < timeZone.length) {budget.visitNode(); state.index++;}
          rejectNonIanaTimeZone(timeZone);
          state.timeZone = new Backend.ZonedDateTime(state.value as bigint, timeZone).timeZoneId;
          state.index = 0;
          state.phase = "calendar";
        }
        if (state.phase === "calendar") {
          const calendar = args[2] === undefined ? "iso8601" : args[2];
          if (typeof calendar !== "string") throw new TypeError("ZonedDateTime calendar must be a string.");
          while (state.index < calendar.length) {budget.visitNode(); state.index++;}
          state.result = createSandboxTemporalZonedDateTime({epochNanoseconds: state.value as bigint, timeZone: state.timeZone!, calendar});
          state.index = 0;
          state.phase = "prototype";
        }
        if (state.phase === "prototype") {
          const target = context?.newTarget ?? constructor;
          const selected = await sandboxGetProperty(target, "prototype", target, budget, context, undefined, state.property ??= {phase: "init"});
          state.prototype = selected !== null && typeof selected === "object" ? selected : getFunctionRealmPrototype(target, "Temporal.ZonedDateTime", prototype);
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
  reflectionMethods.set(constructor, "Temporal.ZonedDateTime.create");
  Object.defineProperty(materializeFunctionProperties(constructor), "prototype", { value: prototype, writable: false });
  Object.defineProperties(prototype, {
    constructor: { value: constructor, writable: true, configurable: true },
    [Symbol.toStringTag]: { value: "Temporal.ZonedDateTime", configurable: true }
  });
  const methods: SandboxClosure[] = [];
  const from = createSandboxClosure({ guest: true, sandbox: true, name: "from", length: 1,
    call: async ([input, options], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const result = await readTemporalZonedDateTime(input, options, budget, context);
      const frame = context?.reflectionFrame?.operation === "Temporal.ZonedDateTime.from" ? context.reflectionFrame : undefined;
      const state = frame?.state as unknown as TemporalInputState | undefined;
      setSandboxPrototype(result, prototype, budget, true, state === undefined ? undefined : state.lookup ??= {});
      createDataCheckpoint(budget, context)(result, 0, true);
      return result;
    }
  });
  reflectionMethods.set(from, "Temporal.ZonedDateTime.from");
  Object.defineProperty(materializeFunctionProperties(constructor), "from", { value: from, writable: true, configurable: true });
  methods.push(from);
  const withFields = createSandboxClosure({ guest: true, sandbox: true, name: "with", length: 1,
    call: async ([input, options], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalZonedDateTimeFields(context?.thisValue);
      const result = await readTemporalZonedDateTime(input, options, budget, context, fields);
      const frame = context?.reflectionFrame?.operation === "Temporal.ZonedDateTime.with" ? context.reflectionFrame : undefined;
      const state = frame?.state as unknown as TemporalInputState | undefined;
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
  reflectionMethods.set(withFields, "Temporal.ZonedDateTime.with");
  Object.defineProperty(prototype, "with", { value: withFields, writable: true, configurable: true });
  methods.push(withFields);
  const compare = createSandboxClosure({ guest: true, sandbox: true, name: "compare", length: 2,
    call: async ([one, two], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const frame = context?.reflectionFrame;
      const state = (frame?.state ?? {phase: "first", input: {phase: "init", index: 0, cursor: 0, normalized: Object.create(null)}}) as {
        phase: "first" | "second"; input: TemporalInputState<TemporalZonedDateTimeFields>; first?: TemporalZonedDateTimeFields;
      };
      if (frame !== undefined) frame.state = state as unknown as SandboxValue;
      const release = retainValues(budget, () => [one, two, state]);
      try {
        if (state.phase === "first") {
          state.first = temporalZonedDateTimeFields(await readTemporalZonedDateTime(one, undefined, budget, context, undefined, state.input));
          state.input = {phase: "init", index: 0, cursor: 0, normalized: Object.create(null)};
          state.phase = "second";
        }
        const second = temporalZonedDateTimeFields(await readTemporalZonedDateTime(two, undefined, budget, context, undefined, state.input));
        return state.first!.epochNanoseconds === second.epochNanoseconds ? 0 : state.first!.epochNanoseconds < second.epochNanoseconds ? -1 : 1;
      } finally { release(); }
    }
  });
  reflectionMethods.set(compare, "Temporal.ZonedDateTime.compare");
  Object.defineProperty(materializeFunctionProperties(constructor), "compare", { value: compare, writable: true, configurable: true });
  methods.push(compare);
  const equals = createSandboxClosure({ guest: true, sandbox: true, name: "equals", length: 1,
    call: async ([other], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const first = temporalZonedDateTimeFields(context?.thisValue);
      let second: TemporalZonedDateTimeFields | undefined;
      const release = retainValues(budget, () => [first, other, second]);
      try {
        second = temporalZonedDateTimeFields(await readTemporalZonedDateTime(other, undefined, budget, context));
        return new Backend.ZonedDateTime(first.epochNanoseconds, first.timeZone, first.calendar)
          .equals(new Backend.ZonedDateTime(second.epochNanoseconds, second.timeZone, second.calendar));
      } finally { release(); }
    }
  });
  reflectionMethods.set(equals, "Temporal.ZonedDateTime.equals");
  Object.defineProperty(prototype, "equals", { value: equals, writable: true, configurable: true });
  methods.push(equals);
  const withTimeZone = createSandboxClosure({ guest: true, sandbox: true, name: "withTimeZone", length: 1,
    call: ([input], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalZonedDateTimeFields(context?.thisValue), frame = context?.reflectionFrame;
      const state = (frame?.state ?? {phase: "input", index: 0}) as {
        phase: "input" | "cost" | "zone" | "create" | "install"; index: number; source?: string; timeZone?: string;
        result?: SandboxValue; lookup?: {value?: SandboxValue; depth?: number};
      };
      if (frame !== undefined) frame.state = state;
      const release = retainValues(budget, () => [fields, input, state]);
      try {
        if (state.phase === "input") {
          if (isSandboxTemporalZonedDateTime(input)) {state.timeZone = temporalZonedDateTimeFields(input).timeZone; state.phase = "create";}
          else {
            if (typeof input !== "string") throw new TypeError("Time zone must be a string or ZonedDateTime.");
            state.source = input; state.phase = "cost";
          }
        }
        if (state.phase === "cost") {
          while (state.index < state.source!.length) {budget.visitNode(); state.index++;}
          state.timeZone = parseTemporalTimeZoneString(state.source!); delete state.source; state.index = 0; state.phase = "zone";
        }
        if (state.phase === "zone") {budget.allocateString(state.timeZone!); state.phase = "create";}
        if (state.phase === "create") {
          state.result = createSandboxTemporalZonedDateTime({ ...fields, timeZone: state.timeZone! }); state.phase = "install";
        }
        setSandboxPrototype(state.result as object, prototype, budget, true, state.lookup ??= {});
        createDataCheckpoint(budget, context)(state.result!, 0, true);
        return state.result!;
      } catch (error) {
        if (frame?.state === state && isFatalSandboxError(error) &&
            (error.budget === "stringLength" || state.phase === "install" && error.budget === "dataSize")) resumableBudgetErrors.add(error);
        throw error;
      } finally { release(); }
    }
  });
  reflectionMethods.set(withTimeZone, "Temporal.ZonedDateTime.withTimeZone");
  Object.defineProperty(prototype, "withTimeZone", { value: withTimeZone, writable: true, configurable: true });
  methods.push(withTimeZone);
  const withCalendar = createSandboxClosure({ guest: true, sandbox: true, name: "withCalendar", length: 1,
    call: ([input], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalZonedDateTimeFields(context?.thisValue);
      const frame = context?.reflectionFrame;
      const state = (frame?.state ?? {phase: "input", cursor: 0}) as {
        phase: "input" | "install"; cursor: number; identifier?: string; result?: SandboxValue; lookup?: {value?: SandboxValue; depth?: number};
      };
      if (frame !== undefined) frame.state = state;
      const release = retainValues(budget, () => [fields, input, state]);
      try {
        if (state.phase === "input") {
          const calendar = readTemporalCalendarIdentifier(input, budget, state);
          state.result = createSandboxTemporalZonedDateTime({ ...fields, calendar });
          state.phase = "install";
        }
        setSandboxPrototype(state.result as object, prototype, budget, true, state.lookup ??= {});
        createDataCheckpoint(budget, context)(state.result!, 0, true);
        return state.result!;
      } catch (error) {
        if (frame?.state === state && isFatalSandboxError(error) &&
            (error.budget === "stringLength" || state.phase === "install" && error.budget === "dataSize")) resumableBudgetErrors.add(error);
        throw error;
      } finally { release(); }
    }
  });
  reflectionMethods.set(withCalendar, "Temporal.ZonedDateTime.withCalendar");
  Object.defineProperty(prototype, "withCalendar", { value: withCalendar, writable: true, configurable: true });
  methods.push(withCalendar);
  const startOfDay = createSandboxClosure({ guest: true, sandbox: true, name: "startOfDay", length: 0,
    call: (_args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalZonedDateTimeFields(context?.thisValue);
      const frame = context?.reflectionFrame;
      const state = (frame?.state ?? {}) as {result?: SandboxValue; lookup?: {value?: SandboxValue; depth?: number}};
      if (frame !== undefined) frame.state = state;
      const release = retainValues(budget, () => [fields, state]);
      try {
        if (state.result === undefined) {
          const value = new Backend.ZonedDateTime(fields.epochNanoseconds, fields.timeZone, fields.calendar).startOfDay();
          state.result = createSandboxTemporalZonedDateTime({ ...fields, epochNanoseconds: value.epochNanoseconds });
        }
        setSandboxPrototype(state.result as object, prototype, budget, true, state.lookup ??= {});
        createDataCheckpoint(budget, context)(state.result, 0, true);
        return state.result;
      } catch (error) {
        if (frame?.state === state && state.result !== undefined && isFatalSandboxError(error) && error.budget === "dataSize")
          resumableBudgetErrors.add(error);
        throw error;
      } finally { release(); }
    }
  });
  reflectionMethods.set(startOfDay, "Temporal.ZonedDateTime.startOfDay");
  Object.defineProperty(prototype, "startOfDay", { value: startOfDay, writable: true, configurable: true });
  methods.push(startOfDay);
  const withPlainTime = createSandboxClosure({ guest: true, sandbox: true, name: "withPlainTime", length: 0,
    call: async ([input], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalZonedDateTimeFields(context?.thisValue), frame = context?.reflectionFrame;
      const state = (frame?.state ?? {phase: "input", input: {phase: "init", index: 0, cursor: 0, normalized: Object.create(null)}}) as {
        phase: "input" | "install"; input: TemporalInputState<TemporalPlainTimeFields>;
        result?: SandboxValue; lookup?: {value?: SandboxValue; depth?: number};
      };
      if (frame !== undefined) frame.state = state as unknown as SandboxValue;
      const release = retainValues(budget, () => [fields, input, state]);
      try {
        if (state.phase === "input") {
          const time = input === undefined ? undefined : await readTemporalPlainTime(input, undefined, budget, context, undefined, state.input);
          const value = new Backend.ZonedDateTime(fields.epochNanoseconds, fields.timeZone, fields.calendar);
          // Resolve the changed local time with compatible disambiguation, not
          // the backend withPlainTime shortcut, which can preserve a later offset.
          const changed = time === undefined ? value.startOfDay()
            : value.toPlainDateTime().withPlainTime(time).toZonedDateTime(fields.timeZone, { disambiguation: "compatible" });
          state.result = createSandboxTemporalZonedDateTime({ ...fields, epochNanoseconds: changed.epochNanoseconds });
          state.phase = "install";
        }
        setSandboxPrototype(state.result as object, prototype, budget, true, state.lookup ??= {});
        createDataCheckpoint(budget, context)(state.result!, 0, true);
        return state.result!;
      } catch (error) {
        if (frame?.state === state && isFatalSandboxError(error) &&
            (error.budget === "stringLength" || state.phase === "install" && error.budget === "dataSize")) resumableBudgetErrors.add(error);
        throw error;
      } finally { release(); }
    }
  });
  reflectionMethods.set(withPlainTime, "Temporal.ZonedDateTime.withPlainTime");
  Object.defineProperty(prototype, "withPlainTime", { value: withPlainTime, writable: true, configurable: true });
  methods.push(withPlainTime);
  const getTimeZoneTransition = createSandboxClosure({ guest: true, sandbox: true, name: "getTimeZoneTransition", length: 1,
    call: async ([input], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalZonedDateTimeFields(context?.thisValue), frame = context?.reflectionFrame;
      const state = (frame?.state ?? {phase: "direction"}) as {
        phase: "direction" | "install"; field?: TemporalFieldState;
        result?: SandboxValue; lookup?: {value?: SandboxValue; depth?: number};
      };
      if (frame !== undefined) frame.state = state;
      const release = retainValues(budget, () => [fields, input, state]);
      try {
        if (state.phase === "direction") {
          if (typeof input !== "string" && (input === null || typeof input !== "object"))
            throw new TypeError("Transition direction requires a string or options object.");
          const field = state.field ??= {phase: "get", cursor: 0};
          if (typeof input === "string" && field.phase === "get") {field.current = input; field.phase = "convert";}
          const direction = await readTemporalInputOption(input, "direction", budget, context, field);
          if (direction === undefined) throw new RangeError("Transition direction is required.");
          if (direction !== "next" && direction !== "previous") throw new RangeError("Invalid transition direction.");
          const transition = new Backend.ZonedDateTime(fields.epochNanoseconds, fields.timeZone, fields.calendar).getTimeZoneTransition(direction);
          state.result = transition === null ? null : createSandboxTemporalZonedDateTime({ ...fields, epochNanoseconds: transition.epochNanoseconds });
          delete state.field;
          state.phase = "install";
        }
        if (state.result === null) return null;
        setSandboxPrototype(state.result as object, prototype, budget, true, state.lookup ??= {});
        createDataCheckpoint(budget, context)(state.result!, 0, true);
        return state.result!;
      } catch (error) {
        if (frame?.state === state && isFatalSandboxError(error) &&
            (error.budget === "stringLength" || state.phase === "install" && error.budget === "dataSize")) resumableBudgetErrors.add(error);
        throw error;
      } finally { release(); }
    }
  });
  reflectionMethods.set(getTimeZoneTransition, "Temporal.ZonedDateTime.getTimeZoneTransition");
  Object.defineProperty(prototype, "getTimeZoneTransition", { value: getTimeZoneTransition, writable: true, configurable: true });
  methods.push(getTimeZoneTransition);
  const round = createSandboxClosure({ guest: true, sandbox: true, name: "round", length: 1,
    call: async ([options], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalZonedDateTimeFields(context?.thisValue), frame = context?.reflectionFrame;
      const state = (frame?.state ?? {phase: "options", index: 0, normalized: Object.create(null)}) as TemporalRoundingState<Backend.TimeUnit | "day"> & {
        phase: "options" | "install"; result?: SandboxValue; lookup?: {value?: SandboxValue; depth?: number};
      };
      if (frame !== undefined) frame.state = state;
      const release = retainValues(budget, () => [fields, options, state]);
      try {
        if (state.phase === "options") {
          const normalized = await readTemporalRoundingOptions(options,
            ["day", "hour", "minute", "second", "millisecond", "microsecond", "nanosecond"], budget, context, state);
          const value = new Backend.ZonedDateTime(fields.epochNanoseconds, fields.timeZone, fields.calendar).round(normalized);
          state.result = createSandboxTemporalZonedDateTime({ ...fields, epochNanoseconds: value.epochNanoseconds });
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
  reflectionMethods.set(round, "Temporal.ZonedDateTime.round");
  Object.defineProperty(prototype, "round", { value: round, writable: true, configurable: true });
  methods.push(round);
  for (const name of ["until", "since"] as const) {
    const method = createSandboxClosure({ guest: true, sandbox: true, name, length: 1,
      call: async ([other, options], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const fields = temporalZonedDateTimeFields(context?.thisValue);
        const frame = context?.reflectionFrame;
        const state = (frame?.state ?? {phase: "input", input: {phase: "init", index: 0, cursor: 0, normalized: Object.create(null)}, index: 0, normalized: Object.create(null)}) as TemporalDifferenceOptionsState & {
          phase: "input" | "options" | "install"; input: TemporalInputState<TemporalZonedDateTimeFields>;
          result?: SandboxValue; lookup?: {value?: SandboxValue; depth?: number};
        };
        if (frame !== undefined) frame.state = state as unknown as SandboxValue;
        const release = retainValues(budget, () => [fields, other, options, state]);
        try {
          if (state.phase === "input") {
            const otherFields = temporalZonedDateTimeFields(await readTemporalZonedDateTime(other, undefined, budget, context, undefined, state.input));
            if (fields.calendar !== otherFields.calendar) throw new RangeError("ZonedDateTime difference requires matching calendars.");
            state.phase = "options";
          }
          if (state.phase === "options") {
            const normalized = await readTemporalDifferenceOptions(options, budget, context, state);
            const otherFields = temporalZonedDateTimeFields(state.input.result);
            const value = new Backend.ZonedDateTime(fields.epochNanoseconds, fields.timeZone, fields.calendar);
            const otherValue = new Backend.ZonedDateTime(otherFields.epochNanoseconds, otherFields.timeZone, otherFields.calendar);
            const duration = value[name](otherValue, normalized);
            // The backend's equal-epoch shortcut can bypass the required zone
            // check. Perform it after backend option validation, before returning.
            const calendarUnits = ["year", "month", "week", "day"];
            const largestUnit = normalized.largestUnit === undefined || normalized.largestUnit === "auto"
              ? normalized.smallestUnit : normalized.largestUnit;
            if (calendarUnits.includes(String(largestUnit)) &&
                !value.equals(new Backend.ZonedDateTime(fields.epochNanoseconds, otherFields.timeZone, fields.calendar)))
              throw new RangeError("Calendar differences require matching time zones.");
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
    reflectionMethods.set(method, `Temporal.ZonedDateTime.${name}`);
    Object.defineProperty(prototype, name, { value: method, writable: true, configurable: true });
    methods.push(method);
  }
  for (const name of ["add", "subtract"] as const) {
    const method = createSandboxClosure({ guest: true, sandbox: true, name, length: 1,
      call: async ([input, options], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const fields = temporalZonedDateTimeFields(context?.thisValue);
        const frame = context?.reflectionFrame;
        const state = (frame?.state ?? {phase: "duration", input: {phase: "input", index: 0, cursor: 0, fields: Object.create(null)}}) as {
          phase: "duration" | "options" | "install"; input: TemporalDurationInputState;
          duration?: Record<string, number>; field?: TemporalFieldState; result?: SandboxValue; lookup?: {value?: SandboxValue; depth?: number};
        };
        if (frame !== undefined) frame.state = state as unknown as SandboxValue;
        const release = retainValues(budget, () => [fields, input, options, state]);
        try {
          if (state.phase === "duration") {
            const duration = await readTemporalDuration(input, budget, context, state.input);
            state.duration = Object.fromEntries(temporalDurationFieldNames.map(key => [key, duration[key]]));
            state.phase = "options";
          }
          if (state.phase === "options") {
            if (options !== undefined && (options === null || typeof options !== "object"))
              throw new TypeError("ZonedDateTime arithmetic options must be an object.");
            const overflow = await readTemporalInputOption(options, "overflow", budget, context, state.field ??= {phase: "get", cursor: 0}) ?? "constrain";
            if (overflow !== "constrain" && overflow !== "reject") throw new RangeError("Invalid Temporal overflow option.");
            const value = new Backend.ZonedDateTime(fields.epochNanoseconds, fields.timeZone, fields.calendar);
            const changed = value[name](state.duration!, { overflow });
            state.result = createSandboxTemporalZonedDateTime({ ...fields, epochNanoseconds: changed.epochNanoseconds });
            delete state.field;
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
    reflectionMethods.set(method, `Temporal.ZonedDateTime.${name}`);
    Object.defineProperty(prototype, name, { value: method, writable: true, configurable: true });
    methods.push(method);
  }
  const toLocaleString = createSandboxClosure({ guest: true, sandbox: true, name: "toLocaleString", length: 0,
    call: async (args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalZonedDateTimeFields(context?.thisValue);
      const release = retainValues(budget, () => [fields, ...args]);
      try {
        return await formatTemporalLocale(args,budget,context,(locales,options)=>{
          const value = new Backend.ZonedDateTime(fields.epochNanoseconds, fields.timeZone, fields.calendar);
          const resolved=new Intl.DateTimeFormat(locales,{...options,timeZone:fields.timeZone} as Intl.DateTimeFormatOptions).resolvedOptions();
          if(needsCalendarFormatAtTime({...resolved},value.epochMilliseconds)) {
            const formatter=createCalendarDateTimeFormat(locales,{...options,timeZone:fields.timeZone});
            return CalendarDateTimeFormat.__formatTemporal({kind:"ZonedDateTime",calendar:fields.calendar,
              epochNanoseconds:fields.epochNanoseconds,timeZone:fields.timeZone},formatter.resolvedOptions().locale,
              {...options,calendar:resolved.calendar,numberingSystem:resolved.numberingSystem} as Intl.DateTimeFormatOptions);
          }
          return value.toLocaleString(locales, options as Intl.DateTimeFormatOptions);
        },true);
      } finally { release(); }
    }
  });
  reflectionMethods.set(toLocaleString,"Temporal.ZonedDateTime.toLocaleString");
  Object.defineProperty(prototype, "toLocaleString", { value: toLocaleString, writable: true, configurable: true });
  methods.push(toLocaleString);
  for (const name of ["toString", "toJSON"] as const) {
    const method = createSandboxClosure({ guest: true, sandbox: true, name, length: 0,
      call: async ([options], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const fields = temporalZonedDateTimeFields(context?.thisValue), frame = context?.reflectionFrame;
        const state = (frame?.state ?? {phase: "options", index: 0, normalized: Object.create(null)}) as TemporalStringOptionsState & {
          phase: "options" | "format" | "result"; result?: string;
        };
        if (frame !== undefined) frame.state = state;
        const release = retainValues(budget, () => [fields, options, state]);
        try {
          if (state.phase === "options") {
            await readTemporalStringOptions(name === "toJSON" ? undefined : options, budget, context, true, true, state);
            state.phase = "format";
          }
          if (state.phase === "format") {
            const value = new Backend.ZonedDateTime(fields.epochNanoseconds, fields.timeZone, fields.calendar);
            state.result = value.toString(state.normalized);
            state.phase = "result";
          }
          return budget.allocateString(state.result!);
        } catch (error) {
          if (frame?.state === state && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
          throw error;
        } finally { release(); }
      }
    });
    reflectionMethods.set(method, `Temporal.ZonedDateTime.${name}`);
    Object.defineProperty(prototype, name, { value: method, writable: true, configurable: true });
    methods.push(method);
  }
  for (const [name, targetPrototype] of [
    ["toInstant", instantPrototype], ["toPlainDate", datePrototype],
    ["toPlainTime", timePrototype], ["toPlainDateTime", dateTimePrototype]
  ] as const) {
    const method = createSandboxClosure({ guest: true, sandbox: true, name, length: 0,
      call: (_args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const fields = temporalZonedDateTimeFields(context?.thisValue);
        const frame = context?.reflectionFrame;
        const state = (frame?.state ?? {}) as {result?: SandboxValue; lookup?: {value?: SandboxValue; depth?: number}};
        if (frame !== undefined) frame.state = state;
        const release = retainValues(budget, () => [fields, state]);
        try {
          if (state.result === undefined) {
            if (name === "toInstant") state.result = createSandboxTemporalInstant(fields.epochNanoseconds);
            else {
              const zoned = new Backend.ZonedDateTime(fields.epochNanoseconds, fields.timeZone, fields.calendar);
              if (name === "toPlainDate") state.result = createSandboxTemporalPlainDate(hostTemporalPlainDateFields(zoned.toPlainDate())!);
              else if (name === "toPlainTime") state.result = createSandboxTemporalPlainTime(hostTemporalPlainTimeFields(zoned.toPlainTime())!);
              else state.result = createSandboxTemporalPlainDateTime(hostTemporalPlainDateTimeFields(zoned.toPlainDateTime())!);
            }
          }
          setSandboxPrototype(state.result as object, targetPrototype, budget, true, state.lookup ??= {});
          createDataCheckpoint(budget, context)(state.result, 0, true);
          return state.result;
        } catch (error) {
          if (frame?.state === state && state.result !== undefined && isFatalSandboxError(error) && error.budget === "dataSize")
            resumableBudgetErrors.add(error);
          throw error;
        } finally { release(); }
      }
    });
    reflectionMethods.set(method, `Temporal.ZonedDateTime.${name}`);
    Object.defineProperty(prototype, name, { value: method, writable: true, configurable: true });
    methods.push(method);
  }
  for (const name of ["calendarId", "timeZoneId", "epochMilliseconds", "epochNanoseconds", "offset", "offsetNanoseconds", "hoursInDay",
    "era", "eraYear", "year", "month", "monthCode", "day", "dayOfWeek", "dayOfYear", "weekOfYear", "yearOfWeek", "daysInWeek",
    "daysInMonth", "daysInYear", "monthsInYear", "inLeapYear", "nanosecond", "microsecond", "millisecond", "second", "minute", "hour"] as const) {
    const getter = createSandboxClosure({ guest: true, sandbox: true, name: `get ${name}`, length: 0,
      call: (_args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const fields = temporalZonedDateTimeFields(context?.thisValue);
        const value = new Backend.ZonedDateTime(fields.epochNanoseconds, fields.timeZone, fields.calendar)[name];
        return typeof value === "string" ? budget.allocateString(value) : value;
      }
    });
    Object.defineProperty(prototype, name, { get: accessorAdapter(getter, "get"), configurable: true });
    methods.push(getter);
  }
  const valueOf = createSandboxClosure({ guest: true, sandbox: true, name: "valueOf", length: 0,
    call: () => { throw new TypeError("Temporal.ZonedDateTime does not support implicit primitive conversion."); }
  });
  Object.defineProperty(prototype, "valueOf", { value: valueOf, writable: true, configurable: true });
  setSandboxPrototype(prototype, getSandboxPrototype(Object.create(null), realmBudget));
  registerRealmPrototype(realmBudget, "Temporal.ZonedDateTime", prototype);
  for (const fn of [constructor, valueOf, ...methods]) registerIntrinsicFunction(realmBudget, fn);
  registerIntrinsicObject(realmBudget, prototype);
  return constructor;
}
