import {createCalendarDateTimeFormat, needsCalendarFormat, outsideDateRange} from "../datetimeformat-calendar.js";
import { formatTemporalLocale } from "./temporal-locale.js";
import { reflectionMethods } from "../reflection-frame.js";
import { readTemporalInputField, readTemporalInputOption, type TemporalFieldState, type TemporalInputState } from "./temporal-input-state.js";
import { recoverMissingIsoMonth } from "../intl-iso-month.js";
import { Temporal as Backend } from "../../intl-data/dist/temporal-engine.js";
import {isFatalSandboxError,resumableBudgetErrors,type Budget} from "../budget.js";
import { accessorAdapter } from "../accessors.js";
import { createDataCheckpoint } from "../data-checkpoint.js";
import { getFunctionRealmPrototype, registerRealmPrototype } from "../function-realm.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import { getSandboxPrototype, materializeFunctionProperties, registerIntrinsicFunction, registerIntrinsicObject, setSandboxPrototype } from "../object-model.js";
import { retainValues } from "../resources.js";
import type {PropertyOperationState} from "../property-operation-state.js";
import { sandboxNumber, type PrimitiveConversionState } from "../string-coercion.js";
import { createSandboxTemporalPlainYearMonth, hostTemporalPlainYearMonthFields, temporalPlainYearMonthFields, type TemporalPlainYearMonthFields } from "../temporal-plain-year-month.js";
import { createSandboxClosure, type SandboxClosure, type SandboxObject, type SandboxValue } from "../values.js";
import { readTemporalPlainYearMonth } from "./temporal-plain-year-month-input.js";
import { createSandboxTemporalPlainDate, hostTemporalPlainDateFields } from "../temporal-plain-date.js";
import { readTemporalDuration, type TemporalDurationInputState } from "./temporal-duration-input.js";
import { createSandboxTemporalDuration, temporalDurationFieldNames } from "../temporal-duration.js";
import { readTemporalDifferenceOptions, type TemporalDifferenceOptionsState } from "./temporal-difference-options.js";

export function createTemporalPlainYearMonthConstructor(realmBudget: Budget, prototype: SandboxObject, plainDatePrototype: object, durationPrototype: object): SandboxClosure {
  const constructor: SandboxClosure = createSandboxClosure({
    guest: true, sandbox: true, name: "PlainYearMonth", length: 2,
    call: () => { throw new TypeError("Temporal.PlainYearMonth requires new."); },
    construct: async (args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const frame=context?.reflectionFrame;
      const state=(frame?.state ?? {phase:"fields",index:0,cursor:0,fields:[]}) as {
        phase:string;index:number;cursor:number;fields:number[];source?:string;calendar?:string;
        conversion?:PrimitiveConversionState;result?:SandboxValue;prototype?:SandboxValue;
        property?:PropertyOperationState;lookup?:{value?:SandboxValue;depth?:number};
      };
      if(frame!==undefined)frame.state=state;
      const release=retainValues(budget,()=>[args,state]);
      try {
        if(state.phase==="fields") {
          while(state.index<2) {
            const number=await sandboxNumber(args[state.index],budget,context,false,state.conversion ??= {phase:"exotic-get",index:0,hook:undefined});
            if(!Number.isFinite(number))throw new RangeError("PlainYearMonth fields must be finite numbers.");
            state.fields.push(Math.trunc(number) || 0);delete state.conversion;state.index++;
          }
          state.phase="calendar";
        }
        if(state.phase==="calendar") {
          const source=args[2]===undefined?"iso8601":args[2];
          if(typeof source!=="string")throw new TypeError("PlainYearMonth calendar must be a string.");
          state.source=source;
          while(state.cursor<source.length){budget.visitNode();state.cursor++;}
          state.calendar=new Backend.PlainYearMonth(2000,1,source).calendarId;state.phase="calendar-result";
        }
        if(state.phase==="calendar-result") {
          try{budget.allocateString(state.calendar!);}
          catch(error){
            if(context?.reflectionFrame?.state===state && isFatalSandboxError(error) && error.budget==="stringLength")resumableBudgetErrors.add(error);
            throw error;
          }
          state.phase="reference";
        }
        if(state.phase==="reference") {
          const number=await sandboxNumber(args[3]===undefined?1:args[3],budget,context,false,state.conversion ??= {phase:"exotic-get",index:0,hook:undefined});
          if(!Number.isFinite(number))throw new RangeError("PlainYearMonth reference day must be finite.");
          state.result=createSandboxTemporalPlainYearMonth({isoYear:state.fields[0],isoMonth:state.fields[1],isoDay:Math.trunc(number) || 0,calendar:state.calendar!});
          delete state.conversion;state.phase="prototype";
        }
        if(state.phase==="prototype") {
          const target=context?.newTarget ?? constructor;
          const selected=await sandboxGetProperty(target,"prototype",target,budget,context,undefined,state.property ??= {phase:"init"});
          state.prototype=selected!==null && typeof selected==="object"?selected:getFunctionRealmPrototype(target,"Temporal.PlainYearMonth",prototype);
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
  reflectionMethods.set(constructor,"Temporal.PlainYearMonth.create");
  Object.defineProperty(materializeFunctionProperties(constructor), "prototype", { value: prototype, writable: false });
  Object.defineProperties(prototype, {
    constructor: { value: constructor, writable: true, configurable: true },
    [Symbol.toStringTag]: { value: "Temporal.PlainYearMonth", configurable: true }
  });
  const getters: SandboxClosure[] = [];
  for (const name of ["calendarId", "era", "eraYear", "year", "month", "monthCode", "daysInMonth", "daysInYear", "monthsInYear", "inLeapYear"] as const) {
    const getter = createSandboxClosure({ guest: true, sandbox: true, name: `get ${name}`, length: 0,
      call: (_args, context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const fields = temporalPlainYearMonthFields(context?.thisValue);
        const value = name === "calendarId" ? fields.calendar
          : new Backend.PlainYearMonth(fields.isoYear, fields.isoMonth, fields.calendar, fields.isoDay)[name];
        return typeof value === "string" ? budget.allocateString(value) : value;
      }
    });
    Object.defineProperty(prototype, name, { get: accessorAdapter(getter, "get"), configurable: true });
    getters.push(getter);
  }
  const methods: SandboxClosure[] = [];
  const toLocaleString = createSandboxClosure({ guest: true, sandbox: true, name: "toLocaleString", length: 0,
    call: async (args, context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalPlainYearMonthFields(context?.thisValue);
      const release = retainValues(budget, () => [fields, ...args]);
      try {
        return await formatTemporalLocale(args,budget,context,(locales,options)=>{
          // Validate the requested zone in guest order, then format the owned
          // calendar date without shifting its year/month by that zone.
          delete options.timeZone;
          const value = new Backend.PlainYearMonth(fields.isoYear, fields.isoMonth, fields.calendar, fields.isoDay);
          const result = ((outsideDateRange(fields) || needsCalendarFormat(new Intl.DateTimeFormat(locales,options as Intl.DateTimeFormatOptions).resolvedOptions().calendar,fields)) ? createCalendarDateTimeFormat(locales,options).format(value) : value.toLocaleString(locales, options as Intl.DateTimeFormatOptions));
          return recoverMissingIsoMonth(result, locales, { ...options, timeZone: "UTC" }, "format", () => [
            new Backend.PlainDate(fields.isoYear, fields.isoMonth, fields.isoDay).toZonedDateTime("UTC").epochMilliseconds
          ]);
        });
      } finally { release(); }
    }
  });
  reflectionMethods.set(toLocaleString,"Temporal.PlainYearMonth.toLocaleString");
  Object.defineProperty(prototype, "toLocaleString", { value: toLocaleString, writable: true, configurable: true });
  methods.push(toLocaleString);
  for (const name of ["until", "since"] as const) {
    const method = createSandboxClosure({ guest: true, sandbox: true, name, length: 1,
      call: async ([other, options], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const fields = temporalPlainYearMonthFields(context?.thisValue);
        const frame = context?.reflectionFrame;
        const state = (frame?.state ?? {phase: "input", input: {phase: "init", index: 0, cursor: 0, normalized: Object.create(null)}, index: 0, normalized: Object.create(null)}) as TemporalDifferenceOptionsState & {
          phase: "input" | "options" | "install"; input: TemporalInputState<TemporalPlainYearMonthFields>;
          result?: SandboxValue; lookup?: {value?: SandboxValue; depth?: number};
        };
        if (frame !== undefined) frame.state = state as unknown as SandboxValue;
        const release = retainValues(budget, () => [fields, other, options, state]);
        try {
          if (state.phase === "input") {
            const otherFields = temporalPlainYearMonthFields(await readTemporalPlainYearMonth(other, undefined, budget, context, undefined, state.input));
            if (fields.calendar !== otherFields.calendar) throw new RangeError("PlainYearMonth difference requires matching calendars.");
            state.phase = "options";
          }
          if (state.phase === "options") {
            const normalized = await readTemporalDifferenceOptions(options, budget, context, state);
            const otherFields = temporalPlainYearMonthFields(state.input.result);
            const value = new Backend.PlainYearMonth(fields.isoYear, fields.isoMonth, fields.calendar, fields.isoDay);
            const otherValue = new Backend.PlainYearMonth(otherFields.isoYear, otherFields.isoMonth, otherFields.calendar, otherFields.isoDay);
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
    reflectionMethods.set(method, `Temporal.PlainYearMonth.${name}`);
    Object.defineProperty(prototype, name, { value: method, writable: true, configurable: true });
    methods.push(method);
  }
  for (const name of ["add", "subtract"] as const) {
    const method = createSandboxClosure({ guest: true, sandbox: true, name, length: 1,
      call: async ([input, options], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const fields = temporalPlainYearMonthFields(context?.thisValue);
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
              throw new TypeError("PlainYearMonth arithmetic options must be an object.");
            const overflow = await readTemporalInputOption(options, "overflow", budget, context, state.field ??= {phase: "get", cursor: 0}) ?? "constrain";
            if (overflow !== "constrain" && overflow !== "reject") throw new RangeError("Invalid Temporal overflow option.");
            const value = new Backend.PlainYearMonth(fields.isoYear, fields.isoMonth, fields.calendar, fields.isoDay);
            const changed = value[name](state.duration!, { overflow });
            state.result = createSandboxTemporalPlainYearMonth(hostTemporalPlainYearMonthFields(changed)!);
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
    reflectionMethods.set(method, `Temporal.PlainYearMonth.${name}`);
    Object.defineProperty(prototype, name, { value: method, writable: true, configurable: true });
    methods.push(method);
  }
  const toPlainDate = createSandboxClosure({ guest: true, sandbox: true, name: "toPlainDate", length: 1,
    call: async ([input], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalPlainYearMonthFields(context?.thisValue), frame = context?.reflectionFrame;
      if (input === null || typeof input !== "object") throw new TypeError("PlainYearMonth toPlainDate requires a day object.");
      const state = (frame?.state ?? {phase: "input"}) as {
        phase: "input" | "install"; field?: TemporalFieldState; result?: SandboxValue;
        lookup?: {value?: SandboxValue; depth?: number};
      };
      if (frame !== undefined) frame.state = state;
      const release = retainValues(budget, () => [fields, input, state]);
      try {
        if (state.phase === "input") {
          const day = await readTemporalInputField(input, "day", budget, context, state.field ??= {phase: "get", cursor: 0});
          if (day === undefined) throw new TypeError("PlainYearMonth toPlainDate requires day.");
          const value = new Backend.PlainYearMonth(fields.isoYear, fields.isoMonth, fields.calendar, fields.isoDay).toPlainDate({day: day as number});
          state.result = createSandboxTemporalPlainDate(hostTemporalPlainDateFields(value)!);
          delete state.field;
          state.phase = "install";
        }
        setSandboxPrototype(state.result as object, plainDatePrototype, budget, true, state.lookup ??= {});
        createDataCheckpoint(budget, context)(state.result, 0, true);
        return state.result;
      } catch (error) {
        if (frame?.state === state && state.phase === "install" && isFatalSandboxError(error) && error.budget === "dataSize")
          resumableBudgetErrors.add(error);
        throw error;
      } finally { release(); }
    }
  });
  reflectionMethods.set(toPlainDate, "Temporal.PlainYearMonth.toPlainDate");
  Object.defineProperty(prototype, "toPlainDate", { value: toPlainDate, writable: true, configurable: true });
  methods.push(toPlainDate);
  const withFields = createSandboxClosure({ guest: true, sandbox: true, name: "with", length: 1,
    call: async ([input, options], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalPlainYearMonthFields(context?.thisValue);
      const result = await readTemporalPlainYearMonth(input, options, budget, context, fields);
      const frame = context?.reflectionFrame?.operation === "Temporal.PlainYearMonth.with" ? context.reflectionFrame : undefined;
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
  reflectionMethods.set(withFields, "Temporal.PlainYearMonth.with");
  Object.defineProperty(prototype, "with", { value: withFields, writable: true, configurable: true });
  methods.push(withFields);
  const from = createSandboxClosure({ guest: true, sandbox: true, name: "from", length: 1,
    call: async ([input, options], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const result = await readTemporalPlainYearMonth(input, options, budget, context);
      const frame = context?.reflectionFrame?.operation === "Temporal.PlainYearMonth.from" ? context.reflectionFrame : undefined;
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
  reflectionMethods.set(from, "Temporal.PlainYearMonth.from");
  Object.defineProperty(materializeFunctionProperties(constructor), "from", { value: from, writable: true, configurable: true });
  methods.push(from);
  const compare = createSandboxClosure({ guest: true, sandbox: true, name: "compare", length: 2,
    call: async ([one, two], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const frame = context?.reflectionFrame;
      const state = (frame?.state ?? {phase: "first", input: {phase: "init", index: 0, cursor: 0, normalized: Object.create(null)}}) as {
        phase: "first" | "second"; input: TemporalInputState<TemporalPlainYearMonthFields>; first?: TemporalPlainYearMonthFields;
      };
      if (frame !== undefined) frame.state = state as unknown as SandboxValue;
      const release = retainValues(budget, () => [one, two, state]);
      try {
        if (state.phase === "first") {
          state.first = temporalPlainYearMonthFields(await readTemporalPlainYearMonth(one, undefined, budget, context, undefined, state.input));
          state.input = {phase: "init", index: 0, cursor: 0, normalized: Object.create(null)};
          state.phase = "second";
        }
        const second = temporalPlainYearMonthFields(await readTemporalPlainYearMonth(two, undefined, budget, context, undefined, state.input));
        for (const name of ["isoYear", "isoMonth", "isoDay"] as const) {
          if (state.first![name] !== second[name]) return state.first![name] < second[name] ? -1 : 1;
        }
        return 0;
      } finally { release(); }
    }
  });
  reflectionMethods.set(compare, "Temporal.PlainYearMonth.compare");
  Object.defineProperty(materializeFunctionProperties(constructor), "compare", { value: compare, writable: true, configurable: true });
  const equals = createSandboxClosure({ guest: true, sandbox: true, name: "equals", length: 1,
    call: async ([input], context) => {
      const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
      const fields = temporalPlainYearMonthFields(context?.thisValue);
      const release = retainValues(budget, () => [fields, input]);
      try {
        const other = temporalPlainYearMonthFields(await readTemporalPlainYearMonth(input, undefined, budget, context));
        return fields.isoYear === other.isoYear && fields.isoMonth === other.isoMonth && fields.isoDay === other.isoDay && fields.calendar === other.calendar;
      } finally { release(); }
    }
  });
  reflectionMethods.set(equals, "Temporal.PlainYearMonth.equals");
  Object.defineProperty(prototype, "equals", { value: equals, writable: true, configurable: true });
  methods.push(compare, equals);
  for (const name of ["toString", "toJSON"] as const) {
    const method = createSandboxClosure({ guest: true, sandbox: true, name, length: 0,
      call: async ([options], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const fields = temporalPlainYearMonthFields(context?.thisValue), frame = context?.reflectionFrame;
        const state = (frame?.state ?? {phase: "options"}) as {
          phase: "options" | "result"; field?: TemporalFieldState; result?: string;
        };
        if (frame !== undefined) frame.state = state;
        const release = retainValues(budget, () => [fields, options, state]);
        try {
          if (state.phase === "options") {
            if (name === "toString" && options !== undefined && (options === null || typeof options !== "object"))
              throw new TypeError("PlainYearMonth formatting options must be an object.");
            const calendarName = await readTemporalInputOption(name === "toJSON" ? undefined : options, "calendarName", budget, context,
              state.field ??= {phase: "get", cursor: 0}) ?? "auto";
            if (calendarName !== "auto" && calendarName !== "always" && calendarName !== "never" && calendarName !== "critical")
              throw new RangeError("Invalid Temporal calendarName option.");
            const value = new Backend.PlainYearMonth(fields.isoYear, fields.isoMonth, fields.calendar, fields.isoDay);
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
    reflectionMethods.set(method, `Temporal.PlainYearMonth.${name}`);
    Object.defineProperty(prototype, name, { value: method, writable: true, configurable: true });
    methods.push(method);
  }
  const valueOf = createSandboxClosure({ guest: true, sandbox: true, name: "valueOf", length: 0,
    call: () => { throw new TypeError("Temporal PlainYearMonth cannot be converted to a primitive value."); }
  });
  Object.defineProperty(prototype, "valueOf", { value: valueOf, writable: true, configurable: true });
  setSandboxPrototype(prototype, getSandboxPrototype(Object.create(null), realmBudget));
  registerRealmPrototype(realmBudget, "Temporal.PlainYearMonth", prototype);
  for (const fn of [constructor, ...getters, ...methods, valueOf]) registerIntrinsicFunction(realmBudget, fn);
  registerIntrinsicObject(realmBudget, prototype);
  return constructor;
}
