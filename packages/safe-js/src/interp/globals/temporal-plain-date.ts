import {createCalendarDateTimeFormat, needsCalendarFormat, outsideDateRange} from "../datetimeformat-calendar.js";
import { formatTemporalLocale } from "./temporal-locale.js";
import { reflectionMethods } from "../reflection-frame.js";
import { readTemporalInputOption, type TemporalFieldState, type TemporalInputState } from "./temporal-input-state.js";
import { Temporal as Backend } from "../../intl-data/dist/temporal-engine.js";
import { isFatalSandboxError, resumableBudgetErrors, type Budget } from "../budget.js";
import { accessorAdapter } from "../accessors.js";
import { createDataCheckpoint } from "../data-checkpoint.js";
import { getFunctionRealmPrototype, registerRealmPrototype } from "../function-realm.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import { createIntrinsicObject, getSandboxPrototype, materializeFunctionProperties, registerIntrinsicFunction, registerIntrinsicObject, setSandboxPrototype } from "../object-model.js";
import { retainValues } from "../resources.js";
import type {PropertyOperationState} from "../property-operation-state.js";
import { sandboxNumber, type PrimitiveConversionState } from "../string-coercion.js";
import { createSandboxTemporalPlainDate, hostTemporalPlainDateFields, temporalPlainDateFields, temporalPlainDateNumericFields, type TemporalPlainDateFields } from "../temporal-plain-date.js";
import { createSandboxClosure, type SandboxClosure, type SandboxValue } from "../values.js";
import { readTemporalCalendarIdentifier } from "./temporal-calendar-identifier.js";
import { readTemporalPlainDate } from "./temporal-plain-date-input.js";
import { readTemporalDuration, type TemporalDurationInputState } from "./temporal-duration-input.js";
import { createSandboxTemporalDuration, temporalDurationFieldNames } from "../temporal-duration.js";
import { readTemporalDifferenceOptions, type TemporalDifferenceOptionsState } from "./temporal-difference-options.js";
import type { TemporalPlainTimeFields } from "../temporal-plain-time.js";
import { readTemporalPlainTime } from "./temporal-plain-time-input.js";
import { createSandboxTemporalPlainDateTime } from "../temporal-plain-date-time.js";
import { createSandboxTemporalZonedDateTime, isSandboxTemporalZonedDateTime, temporalZonedDateTimeFields } from "../temporal-zoned-date-time.js";
import { parseTemporalTimeZoneString } from "../temporal-time-zone-string.js";
import { createSandboxTemporalPlainMonthDay, hostTemporalPlainMonthDayFields } from "../temporal-plain-month-day.js";
import { createSandboxTemporalPlainYearMonth, hostTemporalPlainYearMonthFields } from "../temporal-plain-year-month.js";

export function createTemporalPlainDateConstructor(realmBudget: Budget, durationPrototype: object, plainDateTimePrototype: object, zonedDateTimePrototype: object, plainMonthDayPrototype: object, plainYearMonthPrototype: object): SandboxClosure {
  const prototype = createIntrinsicObject();
  const constructor: SandboxClosure = createSandboxClosure({
    guest: true, sandbox: true, name: "PlainDate", length: 3,
    call: () => { throw new TypeError("Temporal.PlainDate requires new."); },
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
          while(state.index<temporalPlainDateNumericFields.length) {
            const input=args[state.index];
            const number=await sandboxNumber(input,budget,context,false,
              state.conversion ??= {phase:"exotic-get",index:0,hook:undefined});
            if(!Number.isFinite(number))throw new RangeError("PlainDate fields must be finite numbers.");
            state.fields[temporalPlainDateNumericFields[state.index]!]=Math.trunc(number) || 0;
            delete state.conversion;state.index++;
          }
          state.phase="calendar";
        }
        if(state.phase==="calendar") {
          const calendar=args[3]===undefined?"iso8601":args[3];
          if(typeof calendar!=="string")throw new TypeError("PlainDate calendar must be a string.");
          state.calendar=calendar;
          while(state.cursor<calendar.length){budget.visitNode();state.cursor++;}
          state.result=createSandboxTemporalPlainDate({...state.fields,calendar} as TemporalPlainDateFields);state.phase="prototype";
        }
        if(state.phase==="prototype") {
          const target=context?.newTarget ?? constructor;
          const selected=await sandboxGetProperty(target,"prototype",target,budget,context,undefined,state.property ??= {phase:"init"});
          state.prototype=selected!==null && typeof selected==="object"?selected:getFunctionRealmPrototype(target,"Temporal.PlainDate",prototype);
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
  reflectionMethods.set(constructor,"Temporal.PlainDate.create");
  Object.defineProperty(materializeFunctionProperties(constructor), "prototype", { value: prototype, writable: false });
  Object.defineProperties(prototype, {
    constructor: { value: constructor, writable: true, configurable: true },
    [Symbol.toStringTag]: { value: "Temporal.PlainDate", configurable: true }
  });
  const methods: SandboxClosure[] = [];
  const toPlainMonthDay = createSandboxClosure({ guest: true, sandbox: true, name: "toPlainMonthDay", length: 0,
    call: (_args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalPlainDateFields(context?.thisValue);
      const value = new Backend.PlainDate(fields.isoYear, fields.isoMonth, fields.isoDay, fields.calendar).toPlainMonthDay();
      const result = createSandboxTemporalPlainMonthDay(hostTemporalPlainMonthDayFields(value)!);
      setSandboxPrototype(result, plainMonthDayPrototype, budget);
      createDataCheckpoint(budget, context)(result, 0, true);
      return result;
    }
  });
  Object.defineProperty(prototype, "toPlainMonthDay", { value: toPlainMonthDay, writable: true, configurable: true });
  methods.push(toPlainMonthDay);
  const toPlainYearMonth = createSandboxClosure({ guest: true, sandbox: true, name: "toPlainYearMonth", length: 0,
    call: (_args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalPlainDateFields(context?.thisValue);
      const value = new Backend.PlainDate(fields.isoYear, fields.isoMonth, fields.isoDay, fields.calendar).toPlainYearMonth();
      const result = createSandboxTemporalPlainYearMonth(hostTemporalPlainYearMonthFields(value)!);
      setSandboxPrototype(result, plainYearMonthPrototype, budget);
      createDataCheckpoint(budget, context)(result, 0, true);
      return result;
    }
  });
  Object.defineProperty(prototype, "toPlainYearMonth", { value: toPlainYearMonth, writable: true, configurable: true });
  methods.push(toPlainYearMonth);
  const toZonedDateTime = createSandboxClosure({ guest: true, sandbox: true, name: "toZonedDateTime", length: 1,
    call: async ([input], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalPlainDateFields(context?.thisValue);
      const frame = context?.reflectionFrame;
      const state = (frame?.state ?? {phase: "zone-get", cursor: 0, readTime: false,
        input: {phase: "init", index: 0, cursor: 0, normalized: Object.create(null)}}) as {
        phase: "zone-get" | "zone-input" | "cost" | "zone" | "time-get" | "time" | "install";
        cursor: number; readTime: boolean; zoneLike?: SandboxValue; source?: string; timeZone?: string; timeLike?: SandboxValue;
        input: TemporalInputState<TemporalPlainTimeFields>; property?: PropertyOperationState;
        result?: SandboxValue; lookup?: {value?: SandboxValue; depth?: number};
      };
      if (frame !== undefined) frame.state = state as unknown as SandboxValue;
      const release = retainValues(budget, () => [fields, input, state]);
      try {
        if (state.phase === "zone-get") {
          state.zoneLike = input;
          if (input !== null && typeof input === "object") {
            const zone = await sandboxGetProperty(input, "timeZone", input, budget, context, undefined, state.property ??= {phase: "init"});
            if (zone !== undefined) {state.zoneLike = zone; state.readTime = true;}
          }
          delete state.property;
          state.phase = "zone-input";
        }
        if (state.phase === "zone-input") {
          if (isSandboxTemporalZonedDateTime(state.zoneLike)) {
            state.timeZone = temporalZonedDateTimeFields(state.zoneLike).timeZone;
            state.phase = "time-get";
          } else {
            if (typeof state.zoneLike !== "string") throw new TypeError("Time zone must be a string or ZonedDateTime.");
            state.source = state.zoneLike;
            state.phase = "cost";
          }
          delete state.zoneLike;
        }
        if (state.phase === "cost") {
          while (state.cursor < state.source!.length) {budget.visitNode(); state.cursor++;}
          state.timeZone = new Backend.ZonedDateTime(0n, parseTemporalTimeZoneString(state.source!)).timeZoneId;
          delete state.source; state.cursor = 0; state.phase = "zone";
        }
        if (state.phase === "zone") {budget.allocateString(state.timeZone!); state.phase = "time-get";}
        if (state.phase === "time-get") {
          state.timeLike = state.readTime ? await sandboxGetProperty(input, "plainTime", input, budget, context, undefined, state.property ??= {phase: "init"}) : undefined;
          delete state.property; state.phase = "time";
        }
        if (state.phase === "time") {
          const time = state.timeLike === undefined ? undefined : await readTemporalPlainTime(state.timeLike, undefined, budget, context, undefined, state.input);
          const date = new Backend.PlainDate(fields.isoYear, fields.isoMonth, fields.isoDay, fields.calendar);
          const zoned = date.toZonedDateTime({ timeZone: state.timeZone!, plainTime: time });
          state.result = createSandboxTemporalZonedDateTime({ epochNanoseconds: zoned.epochNanoseconds, timeZone: state.timeZone!, calendar: fields.calendar });
          state.phase = "install";
        }
        setSandboxPrototype(state.result as object, zonedDateTimePrototype, budget, true, state.lookup ??= {});
        createDataCheckpoint(budget, context)(state.result!, 0, true);
        return state.result!;
      } catch (error) {
        if (frame?.state === state && isFatalSandboxError(error) &&
            (error.budget === "stringLength" || state.phase === "install" && error.budget === "dataSize")) resumableBudgetErrors.add(error);
        throw error;
      } finally { release(); }
    }
  });
  reflectionMethods.set(toZonedDateTime, "Temporal.PlainDate.toZonedDateTime");
  Object.defineProperty(prototype, "toZonedDateTime", { value: toZonedDateTime, writable: true, configurable: true });
  methods.push(toZonedDateTime);
  const from = createSandboxClosure({ guest: true, sandbox: true, name: "from", length: 1,
    call: async ([input, options], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const result = await readTemporalPlainDate(input, options, budget, context);
      const frame = context?.reflectionFrame?.operation === "Temporal.PlainDate.from" ? context.reflectionFrame : undefined;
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
  reflectionMethods.set(from, "Temporal.PlainDate.from");
  Object.defineProperty(materializeFunctionProperties(constructor), "from", { value: from, writable: true, configurable: true });
  methods.push(from);
  const withFields = createSandboxClosure({ guest: true, sandbox: true, name: "with", length: 1,
    call: async ([input, options], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalPlainDateFields(context?.thisValue);
      const result = await readTemporalPlainDate(input, options, budget, context, fields);
      const frame = context?.reflectionFrame?.operation === "Temporal.PlainDate.with" ? context.reflectionFrame : undefined;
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
  reflectionMethods.set(withFields, "Temporal.PlainDate.with");
  Object.defineProperty(prototype, "with", { value: withFields, writable: true, configurable: true });
  methods.push(withFields);
  const toPlainDateTime = createSandboxClosure({ guest: true, sandbox: true, name: "toPlainDateTime", length: 0,
    call: async ([input], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalPlainDateFields(context?.thisValue), frame = context?.reflectionFrame;
      const state = (frame?.state ?? {phase: "init", index: 0, cursor: 0, normalized: Object.create(null)}) as TemporalInputState<TemporalPlainTimeFields>;
      if (frame !== undefined) frame.state = state as unknown as SandboxValue;
      const release = retainValues(budget, () => [fields, input, state]);
      try {
        if (input === undefined && state.phase === "init") {
          state.fields = {hour: 0, minute: 0, second: 0, millisecond: 0, microsecond: 0, nanosecond: 0};
          state.settings = {overflow: "constrain"};
          state.phase = "done";
        }
        const time = input === undefined ? state.fields! : await readTemporalPlainTime(input, undefined, budget, context, undefined, state);
        const result = state.result ?? createSandboxTemporalPlainDateTime({ ...fields, ...time });
        state.result = result;
        setSandboxPrototype(result as object, plainDateTimePrototype, budget, true, state.lookup ??= {});
        createDataCheckpoint(budget, context)(result, 0, true);
        return result;
      } catch (error) {
        if (frame?.state === state && state.phase === "done" && state.result !== undefined && isFatalSandboxError(error) && error.budget === "dataSize")
          resumableBudgetErrors.add(error);
        throw error;
      } finally { release(); }
    }
  });
  reflectionMethods.set(toPlainDateTime, "Temporal.PlainDate.toPlainDateTime");
  Object.defineProperty(prototype, "toPlainDateTime", { value: toPlainDateTime, writable: true, configurable: true });
  methods.push(toPlainDateTime);
  const compare = createSandboxClosure({ guest: true, sandbox: true, name: "compare", length: 2,
    call: async ([one, two], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const frame = context?.reflectionFrame;
      const state = (frame?.state ?? {phase: "first", input: {phase: "init", index: 0, cursor: 0, normalized: Object.create(null)}}) as {
        phase: "first" | "second"; input: TemporalInputState<TemporalPlainDateFields>; first?: TemporalPlainDateFields;
      };
      if (frame !== undefined) frame.state = state as unknown as SandboxValue;
      const release = retainValues(budget, () => [one, two, state]);
      try {
        if (state.phase === "first") {
          state.first = temporalPlainDateFields(await readTemporalPlainDate(one, undefined, budget, context, undefined, state.input));
          state.input = {phase: "init", index: 0, cursor: 0, normalized: Object.create(null)};
          state.phase = "second";
        }
        const second = temporalPlainDateFields(await readTemporalPlainDate(two, undefined, budget, context, undefined, state.input));
        for (const name of temporalPlainDateNumericFields) {
          if (state.first![name] !== second[name]) return state.first![name] < second[name] ? -1 : 1;
        }
        return 0;
      } finally { release(); }
    }
  });
  reflectionMethods.set(compare, "Temporal.PlainDate.compare");
  const equals = createSandboxClosure({ guest: true, sandbox: true, name: "equals", length: 1,
    call: async ([input], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalPlainDateFields(context?.thisValue);
      const release = retainValues(budget, () => [fields, input]);
      try {
        const other = temporalPlainDateFields(await readTemporalPlainDate(input, undefined, budget, context));
        return fields.calendar === other.calendar && temporalPlainDateNumericFields.every(name => fields[name] === other[name]);
      } finally { release(); }
    }
  });
  reflectionMethods.set(equals, "Temporal.PlainDate.equals");
  Object.defineProperty(materializeFunctionProperties(constructor), "compare", { value: compare, writable: true, configurable: true });
  Object.defineProperty(prototype, "equals", { value: equals, writable: true, configurable: true });
  methods.push(compare, equals);
  for (const name of ["until", "since"] as const) {
    const method = createSandboxClosure({ guest: true, sandbox: true, name, length: 1,
      call: async ([other, options], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const fields = temporalPlainDateFields(context?.thisValue);
        const frame = context?.reflectionFrame;
        const state = (frame?.state ?? {phase: "input", input: {phase: "init", index: 0, cursor: 0, normalized: Object.create(null)}, index: 0, normalized: Object.create(null)}) as TemporalDifferenceOptionsState & {
          phase: "input" | "options" | "install"; input: TemporalInputState<TemporalPlainDateFields>;
          result?: SandboxValue; lookup?: {value?: SandboxValue; depth?: number};
        };
        if (frame !== undefined) frame.state = state as unknown as SandboxValue;
        const release = retainValues(budget, () => [fields, other, options, state]);
        try {
          if (state.phase === "input") {
            const otherFields = temporalPlainDateFields(await readTemporalPlainDate(other, undefined, budget, context, undefined, state.input));
            if (fields.calendar !== otherFields.calendar) throw new RangeError("PlainDate difference requires matching calendars.");
            state.phase = "options";
          }
          if (state.phase === "options") {
            const normalized = await readTemporalDifferenceOptions(options, budget, context, state);
            const otherFields = temporalPlainDateFields(state.input.result);
            const value = new Backend.PlainDate(fields.isoYear, fields.isoMonth, fields.isoDay, fields.calendar);
            const otherValue = new Backend.PlainDate(otherFields.isoYear, otherFields.isoMonth, otherFields.isoDay, otherFields.calendar);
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
    reflectionMethods.set(method, `Temporal.PlainDate.${name}`);
    Object.defineProperty(prototype, name, { value: method, writable: true, configurable: true });
    methods.push(method);
  }
  for (const name of ["add", "subtract"] as const) {
    const method = createSandboxClosure({ guest: true, sandbox: true, name, length: 1,
      call: async ([input, options], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const fields = temporalPlainDateFields(context?.thisValue);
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
            state.duration = Object.fromEntries(temporalDurationFieldNames.map(field => [field, duration[field]]));
            state.phase = "options";
          }
          if (state.phase === "options") {
            if (options !== undefined && (options === null || typeof options !== "object"))
              throw new TypeError("PlainDate arithmetic options must be an object.");
            const overflow = await readTemporalInputOption(options, "overflow", budget, context, state.field ??= {phase: "get", cursor: 0}) ?? "constrain";
            if (overflow !== "constrain" && overflow !== "reject") throw new RangeError("Invalid Temporal overflow option.");
            const value = new Backend.PlainDate(fields.isoYear, fields.isoMonth, fields.isoDay, fields.calendar);
            state.result = createSandboxTemporalPlainDate(hostTemporalPlainDateFields(value[name](state.duration!, { overflow }))!);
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
    reflectionMethods.set(method, `Temporal.PlainDate.${name}`);
    Object.defineProperty(prototype, name, { value: method, writable: true, configurable: true });
    methods.push(method);
  }
  for (const name of ["calendarId", "era", "eraYear", "year", "month", "monthCode", "day", "dayOfWeek", "dayOfYear", "weekOfYear", "yearOfWeek", "daysInWeek", "daysInMonth", "daysInYear", "monthsInYear", "inLeapYear"] as const) {
    const getter = createSandboxClosure({ guest: true, sandbox: true, name: `get ${name}`, length: 0,
      call: (_args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const fields = temporalPlainDateFields(context?.thisValue);
        const value = new Backend.PlainDate(fields.isoYear, fields.isoMonth, fields.isoDay, fields.calendar)[name];
        return typeof value === "string" ? budget.allocateString(value) : value;
      }
    });
    Object.defineProperty(prototype, name, { get: accessorAdapter(getter, "get"), configurable: true });
    methods.push(getter);
  }
  const valueOf = createSandboxClosure({ guest: true, sandbox: true, name: "valueOf", length: 0,
    call: () => { throw new TypeError("Temporal.PlainDate does not support implicit primitive conversion."); }
  });
  Object.defineProperty(prototype, "valueOf", { value: valueOf, writable: true, configurable: true });
  const withCalendar = createSandboxClosure({ guest: true, sandbox: true, name: "withCalendar", length: 1,
    call: ([input], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalPlainDateFields(context?.thisValue);
      const frame = context?.reflectionFrame;
      const state = (frame?.state ?? {phase: "input", cursor: 0}) as {
        phase: "input" | "install"; cursor: number; identifier?: string; result?: SandboxValue; lookup?: {value?: SandboxValue; depth?: number};
      };
      if (frame !== undefined) frame.state = state;
      const release = retainValues(budget, () => [fields, input, state]);
      try {
        if (state.phase === "input") {
          const calendar = readTemporalCalendarIdentifier(input, budget, state);
          state.result = createSandboxTemporalPlainDate({ ...fields, calendar });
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
  reflectionMethods.set(withCalendar, "Temporal.PlainDate.withCalendar");
  Object.defineProperty(prototype, "withCalendar", { value: withCalendar, writable: true, configurable: true });
  methods.push(withCalendar);
  const toLocaleString = createSandboxClosure({ guest: true, sandbox: true, name: "toLocaleString", length: 0,
    call: async (args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalPlainDateFields(context?.thisValue);
      const release = retainValues(budget, () => [fields, ...args]);
      try {
        return await formatTemporalLocale(args,budget,context,(locales,options)=>{
          // Validate the zone in guest read order, then format the date without
          // shifting it, including on hosts without fixed-offset zone support.
          delete options.timeZone;
          const value = new Backend.PlainDate(fields.isoYear, fields.isoMonth, fields.isoDay, fields.calendar);
          return ((outsideDateRange(fields) || needsCalendarFormat(new Intl.DateTimeFormat(locales,options as Intl.DateTimeFormatOptions).resolvedOptions().calendar,fields)) ? createCalendarDateTimeFormat(locales,options).format(value) : value.toLocaleString(locales, options as Intl.DateTimeFormatOptions));
        });
      } finally { release(); }
    }
  });
  reflectionMethods.set(toLocaleString,"Temporal.PlainDate.toLocaleString");
  Object.defineProperty(prototype, "toLocaleString", { value: toLocaleString, writable: true, configurable: true });
  methods.push(toLocaleString);
  for (const name of ["toString", "toJSON"] as const) {
    const method = createSandboxClosure({ guest: true, sandbox: true, name, length: 0,
      call: async ([options], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const fields = temporalPlainDateFields(context?.thisValue), frame = context?.reflectionFrame;
        const state = (frame?.state ?? {phase: "options"}) as {
          phase: "options" | "result"; field?: TemporalFieldState; result?: string;
        };
        if (frame !== undefined) frame.state = state;
        const release = retainValues(budget, () => [fields, options, state]);
        try {
          if (state.phase === "options") {
            if (name === "toString" && options !== undefined && (options === null || typeof options !== "object"))
              throw new TypeError("PlainDate formatting options must be an object.");
            const calendarName = await readTemporalInputOption(name === "toJSON" ? undefined : options, "calendarName", budget, context,
              state.field ??= {phase: "get", cursor: 0}) ?? "auto";
            if (calendarName !== "auto" && calendarName !== "always" && calendarName !== "never" && calendarName !== "critical")
              throw new RangeError("Invalid Temporal calendarName option.");
            const value = new Backend.PlainDate(fields.isoYear, fields.isoMonth, fields.isoDay, fields.calendar);
            state.result = value.toString({ calendarName });
            delete state.field;
            state.phase = "result";
          }
          return budget.allocateString(state.result!);
        } catch (error) {
          if (frame?.state === state && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
          throw error;
        } finally { release(); }
      }
    });
    reflectionMethods.set(method, `Temporal.PlainDate.${name}`);
    Object.defineProperty(prototype, name, { value: method, writable: true, configurable: true });
    methods.push(method);
  }
  setSandboxPrototype(prototype, getSandboxPrototype(Object.create(null), realmBudget));
  registerRealmPrototype(realmBudget, "Temporal.PlainDate", prototype);
  for (const fn of [constructor, valueOf, ...methods]) registerIntrinsicFunction(realmBudget, fn);
  registerIntrinsicObject(realmBudget, prototype);
  return constructor;
}
