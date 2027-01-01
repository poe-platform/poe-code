import {createCalendarDateTimeFormat, needsCalendarFormat, outsideDateRange} from "../datetimeformat-calendar.js";
import { formatTemporalLocale } from "./temporal-locale.js";
import { reflectionMethods } from "../reflection-frame.js";
import {readTemporalInputOption, type TemporalFieldState, type TemporalInputState} from "./temporal-input-state.js";
import { Temporal as Backend } from "../../intl-data/dist/temporal-engine.js";
import { isFatalSandboxError, resumableBudgetErrors, type Budget } from "../budget.js";
import { accessorAdapter } from "../accessors.js";
import { createDataCheckpoint } from "../data-checkpoint.js";
import { getFunctionRealmPrototype, registerRealmPrototype } from "../function-realm.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import { getSandboxPrototype, materializeFunctionProperties, registerIntrinsicFunction, registerIntrinsicObject, setSandboxPrototype } from "../object-model.js";
import { retainValues } from "../resources.js";
import type {PropertyOperationState} from "../property-operation-state.js";
import { sandboxNumber, type PrimitiveConversionState } from "../string-coercion.js";
import { createSandboxTemporalPlainDateTime, temporalPlainDateTimeFields, temporalPlainDateTimeNumericFields, type TemporalPlainDateTimeFields } from "../temporal-plain-date-time.js";
import { createSandboxClosure, type SandboxClosure, type SandboxObject, type SandboxValue } from "../values.js";
import { readTemporalStringOptions, type TemporalStringOptionsState } from "./temporal-string-options.js";
import { readTemporalPlainTime } from "./temporal-plain-time-input.js";
import { createSandboxTemporalPlainTime, type TemporalPlainTimeFields } from "../temporal-plain-time.js";
import { readTemporalPlainDateTime } from "./temporal-plain-date-time-input.js";
import { readTemporalCalendarIdentifier } from "./temporal-calendar-identifier.js";
import { readTemporalRoundingOptions, type TemporalRoundingState } from "./temporal-rounding-options.js";
import { addTemporalPlainDateTime } from "./temporal-plain-date-time-arithmetic.js";
import { readTemporalDifferenceOptions, type TemporalDifferenceOptionsState } from "./temporal-difference-options.js";
import { createSandboxTemporalDuration, temporalDurationFieldNames } from "../temporal-duration.js";
import { createSandboxTemporalPlainDate } from "../temporal-plain-date.js";
import { createSandboxTemporalZonedDateTime, isSandboxTemporalZonedDateTime, temporalZonedDateTimeFields } from "../temporal-zoned-date-time.js";
import { parseTemporalTimeZoneString } from "../temporal-time-zone-string.js";

export function createTemporalPlainDateTimeConstructor(realmBudget: Budget, plainTimePrototype: object, durationPrototype: object, plainDatePrototype: object, prototype: SandboxObject, zonedDateTimePrototype: object): SandboxClosure {
  const constructor: SandboxClosure = createSandboxClosure({
    guest: true, sandbox: true, name: "PlainDateTime", length: 3,
    call: () => { throw new TypeError("Temporal.PlainDateTime requires new."); },
    construct: async (args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const frame=context?.reflectionFrame;
      const state=(frame?.state ?? {phase:"fields",index:0,cursor:0,fields:Object.create(null)}) as {
        phase:string;index:number;cursor:number;calendar?:string;fields:Record<string,number>;conversion?:PrimitiveConversionState;
        result?:SandboxValue;prototype?:SandboxValue;property?:PropertyOperationState;lookup?:{value?:SandboxValue;depth?:number};
      };
      if(frame!==undefined)frame.state=state;
      const release=retainValues(budget,()=>[args,state]);
      try {
        if(state.phase==="fields") {
          while(state.index<temporalPlainDateTimeNumericFields.length) {
            const input=args[state.index];
            const number=state.index>=3 && input===undefined?0:await sandboxNumber(input,budget,context,false,
              state.conversion ??= {phase:"exotic-get",index:0,hook:undefined});
            if(!Number.isFinite(number))throw new RangeError("PlainDateTime fields must be finite numbers.");
            state.fields[temporalPlainDateTimeNumericFields[state.index]!]=Math.trunc(number) || 0;
            delete state.conversion;state.index++;
          }
          state.phase="calendar";
        }
        if(state.phase==="calendar") {
          const calendar=args[9]===undefined?"iso8601":args[9];
          if(typeof calendar!=="string")throw new TypeError("PlainDateTime calendar must be a string.");
          state.calendar=calendar;
          while(state.cursor<calendar.length){budget.visitNode();state.cursor++;}
          state.result=createSandboxTemporalPlainDateTime({...state.fields,calendar} as TemporalPlainDateTimeFields);state.phase="prototype";
        }
        if(state.phase==="prototype") {
          const target=context?.newTarget ?? constructor;
          const selected=await sandboxGetProperty(target,"prototype",target,budget,context,undefined,state.property ??= {phase:"init"});
          state.prototype=selected!==null && typeof selected==="object"?selected:getFunctionRealmPrototype(target,"Temporal.PlainDateTime",prototype);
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
  reflectionMethods.set(constructor,"Temporal.PlainDateTime.create");
  Object.defineProperty(materializeFunctionProperties(constructor), "prototype", { value: prototype, writable: false });
  Object.defineProperties(prototype, {
    constructor: { value: constructor, writable: true, configurable: true },
    [Symbol.toStringTag]: { value: "Temporal.PlainDateTime", configurable: true }
  });
  const getters: SandboxClosure[] = [];
  for (const name of ["calendarId", "era", "eraYear", "year", "month", "monthCode", "day", "hour", "minute", "second", "millisecond", "microsecond", "nanosecond", "dayOfWeek", "dayOfYear", "weekOfYear", "yearOfWeek", "daysInWeek", "daysInMonth", "daysInYear", "monthsInYear", "inLeapYear"] as const) {
    const getter = createSandboxClosure({ guest: true, sandbox: true, name: `get ${name}`, length: 0,
      call: (_args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const fields = temporalPlainDateTimeFields(context?.thisValue);
        const value = new Backend.PlainDateTime(fields.isoYear, fields.isoMonth, fields.isoDay,
          fields.hour, fields.minute, fields.second, fields.millisecond, fields.microsecond, fields.nanosecond, fields.calendar)[name];
        return typeof value === "string" ? budget.allocateString(value) : value;
      }
    });
    Object.defineProperty(prototype, name, { get: accessorAdapter(getter, "get"), configurable: true });
    getters.push(getter);
  }
  const valueOf = createSandboxClosure({ guest: true, sandbox: true, name: "valueOf", length: 0,
    call: () => { throw new TypeError("Temporal.PlainDateTime does not support implicit primitive conversion."); }
  });
  Object.defineProperty(prototype, "valueOf", { value: valueOf, writable: true, configurable: true });
  const from = createSandboxClosure({ guest: true, sandbox: true, name: "from", length: 1,
    call: async ([input, options], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const result = await readTemporalPlainDateTime(input, options, budget, context);
      const frame = context?.reflectionFrame?.operation === "Temporal.PlainDateTime.from" ? context.reflectionFrame : undefined;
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
  reflectionMethods.set(from, "Temporal.PlainDateTime.from");
  Object.defineProperty(materializeFunctionProperties(constructor), "from", { value: from, writable: true, configurable: true });
  const withFields = createSandboxClosure({ guest: true, sandbox: true, name: "with", length: 1,
    call: async ([input, options], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalPlainDateTimeFields(context?.thisValue);
      const result = await readTemporalPlainDateTime(input, options, budget, context, fields);
      const frame = context?.reflectionFrame?.operation === "Temporal.PlainDateTime.with" ? context.reflectionFrame : undefined;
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
  reflectionMethods.set(withFields, "Temporal.PlainDateTime.with");
  Object.defineProperty(prototype, "with", { value: withFields, writable: true, configurable: true });
  const arithmetic: SandboxClosure[] = [];
  for (const name of ["until", "since"] as const) {
    const method = createSandboxClosure({ guest: true, sandbox: true, name, length: 1,
      call: async ([other, options], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const fields = temporalPlainDateTimeFields(context?.thisValue);
        const frame = context?.reflectionFrame;
        const state = (frame?.state ?? {phase: "input", input: {phase: "init", index: 0, cursor: 0, normalized: Object.create(null)}, index: 0, normalized: Object.create(null)}) as TemporalDifferenceOptionsState & {
          phase: "input" | "options" | "install"; input: TemporalInputState<TemporalPlainDateTimeFields>;
          result?: SandboxValue; lookup?: {value?: SandboxValue; depth?: number};
        };
        if (frame !== undefined) frame.state = state as unknown as SandboxValue;
        const release = retainValues(budget, () => [fields, other, options, state]);
        try {
          if (state.phase === "input") {
            const otherFields = temporalPlainDateTimeFields(await readTemporalPlainDateTime(other, undefined, budget, context, undefined, state.input));
            if (fields.calendar !== otherFields.calendar) throw new RangeError("PlainDateTime difference requires matching calendars.");
            state.phase = "options";
          }
          if (state.phase === "options") {
            const normalized = await readTemporalDifferenceOptions(options, budget, context, state);
            const otherFields = temporalPlainDateTimeFields(state.input.result);
            const value = new Backend.PlainDateTime(fields.isoYear, fields.isoMonth, fields.isoDay,
              fields.hour, fields.minute, fields.second, fields.millisecond, fields.microsecond, fields.nanosecond, fields.calendar);
            const otherValue = new Backend.PlainDateTime(otherFields.isoYear, otherFields.isoMonth, otherFields.isoDay,
              otherFields.hour, otherFields.minute, otherFields.second, otherFields.millisecond, otherFields.microsecond, otherFields.nanosecond, otherFields.calendar);
            const duration = value[name](otherValue, normalized);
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
    reflectionMethods.set(method, `Temporal.PlainDateTime.${name}`);
    Object.defineProperty(prototype, name, { value: method, writable: true, configurable: true });
    arithmetic.push(method);
  }
  for (const name of ["add", "subtract"] as const) {
    const method = createSandboxClosure({ guest: true, sandbox: true, name, length: 1,
      call: async ([input, options], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const fields = temporalPlainDateTimeFields(context?.thisValue);
        const result = await addTemporalPlainDateTime(fields, input, options, name, budget, context);
        const state = context?.reflectionFrame?.state as {lookup?: {value?: SandboxValue; depth?: number}} | undefined;
        setSandboxPrototype(result, prototype, budget, true, state === undefined ? undefined : state.lookup ??= {});
        createDataCheckpoint(budget, context)(result, 0, true);
        return result;
      }
    });
    reflectionMethods.set(method, `Temporal.PlainDateTime.${name}`);
    Object.defineProperty(prototype, name, { value: method, writable: true, configurable: true });
    arithmetic.push(method);
  }
  const compare = createSandboxClosure({ guest: true, sandbox: true, name: "compare", length: 2,
    call: async ([one, two], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const frame = context?.reflectionFrame;
      const state = (frame?.state ?? {phase: "first", input: {phase: "init", index: 0, cursor: 0, normalized: Object.create(null)}}) as {
        phase: "first" | "second"; input: TemporalInputState<TemporalPlainDateTimeFields>; first?: TemporalPlainDateTimeFields;
      };
      if (frame !== undefined) frame.state = state as unknown as SandboxValue;
      const release = retainValues(budget, () => [one, two, state]);
      try {
        if (state.phase === "first") {
          state.first = temporalPlainDateTimeFields(await readTemporalPlainDateTime(one, undefined, budget, context, undefined, state.input));
          state.input = {phase: "init", index: 0, cursor: 0, normalized: Object.create(null)};
          state.phase = "second";
        }
        const second = temporalPlainDateTimeFields(await readTemporalPlainDateTime(two, undefined, budget, context, undefined, state.input));
        for (const name of temporalPlainDateTimeNumericFields) {
          if (state.first![name] !== second[name]) return state.first![name] < second[name] ? -1 : 1;
        }
        return 0;
      } finally { release(); }
    }
  });
  reflectionMethods.set(compare, "Temporal.PlainDateTime.compare");
  const equals = createSandboxClosure({ guest: true, sandbox: true, name: "equals", length: 1,
    call: async ([input], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalPlainDateTimeFields(context?.thisValue);
      const release = retainValues(budget, () => [fields, input]);
      try {
        const other = temporalPlainDateTimeFields(await readTemporalPlainDateTime(input, undefined, budget, context));
        return fields.calendar === other.calendar && temporalPlainDateTimeNumericFields.every(name => fields[name] === other[name]);
      } finally { release(); }
    }
  });
  reflectionMethods.set(equals, "Temporal.PlainDateTime.equals");
  Object.defineProperty(materializeFunctionProperties(constructor), "compare", { value: compare, writable: true, configurable: true });
  Object.defineProperty(prototype, "equals", { value: equals, writable: true, configurable: true });
  const toPlainTime = createSandboxClosure({ guest: true, sandbox: true, name: "toPlainTime", length: 0,
    call: (_args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const result = createSandboxTemporalPlainTime(temporalPlainDateTimeFields(context?.thisValue));
      setSandboxPrototype(result, plainTimePrototype, budget);
      createDataCheckpoint(budget, context)(result, 0, true);
      return result;
    }
  });
  const toZonedDateTime = createSandboxClosure({ guest: true, sandbox: true, name: "toZonedDateTime", length: 1,
    call: async ([input, options], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalPlainDateTimeFields(context?.thisValue);
      const frame = context?.reflectionFrame;
      const state = (frame?.state ?? {phase: "input", index: 0}) as {
        phase: "input" | "cost" | "zone" | "option" | "install"; index: number; source?: string; timeZone?: string;
        field?: TemporalFieldState; result?: SandboxValue; lookup?: {value?: SandboxValue; depth?: number};
      };
      if (frame !== undefined) frame.state = state as unknown as SandboxValue;
      const release = retainValues(budget, () => [fields, input, options, state]);
      try {
        if (state.phase === "input") {
          if (isSandboxTemporalZonedDateTime(input)) {state.timeZone = temporalZonedDateTimeFields(input).timeZone; state.phase = "option";}
          else {
            if (typeof input !== "string") throw new TypeError("Time zone must be a string or ZonedDateTime.");
            state.source = input; state.phase = "cost";
          }
        }
        if (state.phase === "cost") {
          while (state.index < state.source!.length) {budget.visitNode(); state.index++;}
          state.timeZone = new Backend.ZonedDateTime(0n, parseTemporalTimeZoneString(state.source!)).timeZoneId;
          delete state.source; state.index = 0; state.phase = "zone";
        }
        if (state.phase === "zone") {budget.allocateString(state.timeZone!); state.phase = "option";}
        if (state.phase === "option") {
          if (options !== undefined && (options === null || typeof options !== "object")) throw new TypeError("Zoned conversion options must be an object.");
          const disambiguation = await readTemporalInputOption(options, "disambiguation", budget, context, state.field ??= {phase: "get", cursor: 0}) ?? "compatible";
          if (disambiguation !== "compatible" && disambiguation !== "earlier" && disambiguation !== "later" && disambiguation !== "reject")
            throw new RangeError("Invalid Temporal disambiguation.");
          const value = new Backend.PlainDateTime(fields.isoYear, fields.isoMonth, fields.isoDay,
            fields.hour, fields.minute, fields.second, fields.millisecond, fields.microsecond, fields.nanosecond, fields.calendar);
          const zoned = value.toZonedDateTime(state.timeZone!, { disambiguation });
          state.result = createSandboxTemporalZonedDateTime({ epochNanoseconds: zoned.epochNanoseconds, timeZone: state.timeZone!, calendar: fields.calendar });
          delete state.field; state.phase = "install";
        }
        setSandboxPrototype(state.result as object, zonedDateTimePrototype, budget, true, state.lookup ??= {});
        createDataCheckpoint(budget, context)(state.result!, 0, true);
        return state.result!;
      } catch (error) {
        if (frame?.state === state && isFatalSandboxError(error) &&
            ((state.phase === "zone" || state.phase === "install") && error.budget === "stringLength" ||
              state.phase === "install" && error.budget === "dataSize")) resumableBudgetErrors.add(error);
        throw error;
      } finally { release(); }
    }
  });
  reflectionMethods.set(toZonedDateTime, "Temporal.PlainDateTime.toZonedDateTime");
  Object.defineProperty(prototype, "toZonedDateTime", { value: toZonedDateTime, writable: true, configurable: true });
  const toPlainDate = createSandboxClosure({ guest: true, sandbox: true, name: "toPlainDate", length: 0,
    call: (_args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const result = createSandboxTemporalPlainDate(temporalPlainDateTimeFields(context?.thisValue));
      setSandboxPrototype(result, plainDatePrototype, budget);
      createDataCheckpoint(budget, context)(result, 0, true);
      return result;
    }
  });
  const withPlainTime = createSandboxClosure({ guest: true, sandbox: true, name: "withPlainTime", length: 0,
    call: async ([input], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalPlainDateTimeFields(context?.thisValue), frame = context?.reflectionFrame;
      const state = (frame?.state ?? {phase: "input", input: {phase: "init", index: 0, cursor: 0, normalized: Object.create(null)}}) as {
        phase: "input" | "install"; input: TemporalInputState<TemporalPlainTimeFields>;
        result?: SandboxValue; lookup?: {value?: SandboxValue; depth?: number};
      };
      if (frame !== undefined) frame.state = state as unknown as SandboxValue;
      const release = retainValues(budget, () => [fields, input, state]);
      try {
        if (state.phase === "input") {
          const time = input === undefined
            ? { hour: 0, minute: 0, second: 0, millisecond: 0, microsecond: 0, nanosecond: 0 }
            : await readTemporalPlainTime(input, undefined, budget, context, undefined, state.input);
          state.result = createSandboxTemporalPlainDateTime({ ...fields, ...time });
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
  reflectionMethods.set(withPlainTime, "Temporal.PlainDateTime.withPlainTime");
  const withCalendar = createSandboxClosure({ guest: true, sandbox: true, name: "withCalendar", length: 1,
    call: ([input], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalPlainDateTimeFields(context?.thisValue);
      const frame = context?.reflectionFrame;
      const state = (frame?.state ?? {phase: "input", cursor: 0}) as {
        phase: "input" | "install"; cursor: number; identifier?: string; result?: SandboxValue; lookup?: {value?: SandboxValue; depth?: number};
      };
      if (frame !== undefined) frame.state = state;
      const release = retainValues(budget, () => [fields, input, state]);
      try {
        if (state.phase === "input") {
          const calendar = readTemporalCalendarIdentifier(input, budget, state);
          state.result = createSandboxTemporalPlainDateTime({ ...fields, calendar });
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
  reflectionMethods.set(withCalendar, "Temporal.PlainDateTime.withCalendar");
  Object.defineProperties(prototype, {
    toPlainTime: { value: toPlainTime, writable: true, configurable: true },
    toPlainDate: { value: toPlainDate, writable: true, configurable: true },
    withCalendar: { value: withCalendar, writable: true, configurable: true },
    withPlainTime: { value: withPlainTime, writable: true, configurable: true }
  });
  const round = createSandboxClosure({ guest: true, sandbox: true, name: "round", length: 1,
    call: async ([options], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalPlainDateTimeFields(context?.thisValue), frame = context?.reflectionFrame;
      const state = (frame?.state ?? {phase: "options", index: 0, normalized: Object.create(null)}) as TemporalRoundingState<Backend.TimeUnit | "day"> & {
        phase: "options" | "install"; result?: SandboxValue; lookup?: {value?: SandboxValue; depth?: number};
      };
      if (frame !== undefined) frame.state = state;
      const release = retainValues(budget, () => [fields, options, state]);
      try {
        if (state.phase === "options") {
          const normalized = await readTemporalRoundingOptions(options,
            ["day", "hour", "minute", "second", "millisecond", "microsecond", "nanosecond"], budget, context, state);
          const rounded = new Backend.PlainDateTime(fields.isoYear, fields.isoMonth, fields.isoDay,
            fields.hour, fields.minute, fields.second, fields.millisecond, fields.microsecond, fields.nanosecond).round(normalized);
          state.result = createSandboxTemporalPlainDateTime({
            isoYear: rounded.year, isoMonth: rounded.month, isoDay: rounded.day,
            hour: rounded.hour, minute: rounded.minute, second: rounded.second,
            millisecond: rounded.millisecond, microsecond: rounded.microsecond, nanosecond: rounded.nanosecond,
            calendar: fields.calendar
          });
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
  reflectionMethods.set(round, "Temporal.PlainDateTime.round");
  Object.defineProperty(prototype, "round", { value: round, writable: true, configurable: true });
  const formatting: SandboxClosure[] = [];
  const toLocaleString = createSandboxClosure({ guest: true, sandbox: true, name: "toLocaleString", length: 0,
    call: async (args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalPlainDateTimeFields(context?.thisValue);
      const release = retainValues(budget, () => [fields, ...args]);
      try {
        return await formatTemporalLocale(args,budget,context,(locales,options)=>{
          // The zone has been validated in guest read order. PlainDateTime
          // formats wall-clock fields, including on hosts without offset zones.
          delete options.timeZone;
          const value = new Backend.PlainDateTime(fields.isoYear, fields.isoMonth, fields.isoDay,
            fields.hour, fields.minute, fields.second, fields.millisecond, fields.microsecond, fields.nanosecond, fields.calendar);
          return ((outsideDateRange(fields) || needsCalendarFormat(new Intl.DateTimeFormat(locales,options as Intl.DateTimeFormatOptions).resolvedOptions().calendar,fields)) ? createCalendarDateTimeFormat(locales,options).format(value) : value.toLocaleString(locales, options as Intl.DateTimeFormatOptions));
        });
      } finally { release(); }
    }
  });
  reflectionMethods.set(toLocaleString,"Temporal.PlainDateTime.toLocaleString");
  Object.defineProperty(prototype, "toLocaleString", { value: toLocaleString, writable: true, configurable: true });
  formatting.push(toLocaleString);
  for (const name of ["toString", "toJSON"] as const) {
    const method = createSandboxClosure({ guest: true, sandbox: true, name, length: 0,
      call: async ([options], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const fields = temporalPlainDateTimeFields(context?.thisValue), frame = context?.reflectionFrame;
        const state = (frame?.state ?? {phase: "options", index: 0, normalized: Object.create(null)}) as TemporalStringOptionsState & {
          phase: "options" | "format" | "result"; result?: string;
        };
        if (frame !== undefined) frame.state = state;
        const release = retainValues(budget, () => [fields, options, state]);
        try {
          if (state.phase === "options") {
            await readTemporalStringOptions(name === "toJSON" ? undefined : options, budget, context, true, false, state);
            state.phase = "format";
          }
          if (state.phase === "format") {
            const value = new Backend.PlainDateTime(fields.isoYear, fields.isoMonth, fields.isoDay,
              fields.hour, fields.minute, fields.second, fields.millisecond, fields.microsecond, fields.nanosecond, fields.calendar);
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
    reflectionMethods.set(method, `Temporal.PlainDateTime.${name}`);
    Object.defineProperty(prototype, name, { value: method, writable: true, configurable: true });
    formatting.push(method);
  }
  setSandboxPrototype(prototype, getSandboxPrototype(Object.create(null), realmBudget));
  registerRealmPrototype(realmBudget, "Temporal.PlainDateTime", prototype);
  for (const fn of [constructor, from, withFields, compare, equals, valueOf, toPlainTime, toPlainDate, toZonedDateTime, withPlainTime, withCalendar, round, ...arithmetic, ...getters, ...formatting]) registerIntrinsicFunction(realmBudget, fn);
  registerIntrinsicObject(realmBudget, prototype);
  return constructor;
}
