import { Temporal as Backend } from "../../intl-data/dist/temporal-engine.js";
import {isFatalSandboxError, resumableBudgetErrors, type Budget} from "../budget.js";
import {invokeBuiltinClosure} from "../builtin-call.js";
import {reflectionMethods} from "../reflection-frame.js";
import { createDataCheckpoint } from "../data-checkpoint.js";
import { createIntrinsicObject, getSandboxPrototype, registerIntrinsicFunction, registerIntrinsicObject, setSandboxPrototype } from "../object-model.js";
import { retainValues } from "../resources.js";
import { createSandboxTemporalInstant } from "../temporal-instant.js";
import { createSandboxTemporalPlainDate, hostTemporalPlainDateFields } from "../temporal-plain-date.js";
import { createSandboxTemporalPlainDateTime, hostTemporalPlainDateTimeFields } from "../temporal-plain-date-time.js";
import { createSandboxTemporalPlainTime, hostTemporalPlainTimeFields } from "../temporal-plain-time.js";
import { parseTemporalTimeZoneString } from "../temporal-time-zone-string.js";
import { createSandboxTemporalZonedDateTime, isSandboxTemporalZonedDateTime, temporalZonedDateTimeFields } from "../temporal-zoned-date-time.js";
import { createSandboxClosure, type SandboxClosure, type SandboxValue } from "../values.js";

export function createTemporalNowNamespace(
  realmBudget: Budget,
  clock: SandboxClosure,
  defaultTimeZone: SandboxClosure,
  prototypes: { Instant: object; ZonedDateTime: object; PlainDateTime: object; PlainDate: object; PlainTime: object }
) {
  const namespace = createIntrinsicObject();
  Object.defineProperty(namespace, Symbol.toStringTag, { value: "Temporal.Now", configurable: true });
  for (const name of ["timeZoneId", "instant", "plainDateTimeISO", "zonedDateTimeISO", "plainDateISO", "plainTimeISO"] as const) {
    const prototype = name === "instant" ? prototypes.Instant : name === "zonedDateTimeISO" ? prototypes.ZonedDateTime
      : name === "plainDateTimeISO" ? prototypes.PlainDateTime : name === "plainDateISO" ? prototypes.PlainDate : prototypes.PlainTime;
    const method = createSandboxClosure({ guest: true, sandbox: true, name, length: 0,
      retainedValues: () => [clock, defaultTimeZone],
      call: async ([input], context) => {
        const budget = realmBudget.forExecution(context?.execution?.budget ?? realmBudget);
        const frame = context?.reflectionFrame;
        const state = (frame?.state ?? {phase: name === "instant" ? "clock" : "zone", index: 0}) as {
          phase: string; index: number; zone?: string; result?: SandboxValue;
          lookup?: {value?: SandboxValue; depth?: number};
        };
        if (frame !== undefined) frame.state = state;
        const release = retainValues(budget, () => [input, state]);
        try {
          if (state.phase === "zone") {
            const zone = name === "timeZoneId" || input === undefined
              ? await invokeBuiltinClosure(defaultTimeZone, [], budget, context, undefined) : input;
            if (name === "timeZoneId") {
              if (typeof zone !== "string") throw new TypeError("Default time zone must be a string.");
              state.zone = zone;
              state.phase = "admit";
            } else if (isSandboxTemporalZonedDateTime(zone)) {
              state.zone = temporalZonedDateTimeFields(zone).timeZone;
              state.phase = "resolve";
            } else {
              if (typeof zone !== "string") throw new TypeError("Time zone must be a string or ZonedDateTime.");
              state.zone = zone;
              state.phase = "cost";
            }
          }
          if (state.phase === "cost") {
            while (state.index < state.zone!.length) {
              const cost = Math.min(state.zone!.length - state.index, Math.max(1, (budget.limits.maxSteps ?? Infinity) - budget.stepsUsed));
              budget.visitNode(cost); state.index += cost;
            }
            state.zone = parseTemporalTimeZoneString(state.zone!);
            state.index = 0;
            state.phase = "admit";
          }
          if (state.phase === "admit") {
            budget.allocateString(state.zone!);
            if (name === "timeZoneId") return state.zone!;
            state.phase = "resolve";
          }
          if (state.phase === "resolve") {
            // Resolve named identifiers before sampling time, including unknown IANA names.
            state.zone = new Backend.ZonedDateTime(0n, state.zone!).timeZoneId;
            state.phase = "clock";
          }
          if (state.phase === "clock") {
            const milliseconds = await clock.call([], context);
            if (typeof milliseconds !== "number") throw new TypeError("Temporal clock must return milliseconds.");
            // RunClock exposes integer milliseconds; conversion preserves its actual precision.
            const epoch = BigInt(milliseconds) * 1000000n;
            if (name === "instant") state.result = createSandboxTemporalInstant(epoch);
            else {
              const zoned = new Backend.ZonedDateTime(epoch, state.zone!);
              if (name === "zonedDateTimeISO")
                state.result = createSandboxTemporalZonedDateTime({epochNanoseconds: epoch, timeZone: zoned.timeZoneId, calendar: "iso8601"});
              else if (name === "plainDateTimeISO")
                state.result = createSandboxTemporalPlainDateTime(hostTemporalPlainDateTimeFields(zoned.toPlainDateTime())!);
              else if (name === "plainDateISO")
                state.result = createSandboxTemporalPlainDate(hostTemporalPlainDateFields(zoned.toPlainDate())!);
              else state.result = createSandboxTemporalPlainTime(hostTemporalPlainTimeFields(zoned.toPlainTime())!);
            }
            delete state.zone;
            state.phase = "install";
          }
          setSandboxPrototype(state.result as object, prototype, budget, true, state.lookup ??= {});
          createDataCheckpoint(budget, context)(state.result!, 0, true);
          return state.result!;
        } catch (error) {
          if (frame !== undefined && isFatalSandboxError(error) &&
              (state.phase === "admit" && (error.budget === "stringLength" || error.budget === "dataSize") || state.phase === "install" && error.budget === "dataSize"))
            resumableBudgetErrors.add(error);
          throw error;
        } finally { release(); }
      }
    });
    reflectionMethods.set(method, `Temporal.Now.${name}`);
    Object.defineProperty(namespace, name, { value: method, writable: true, configurable: true });
    registerIntrinsicFunction(realmBudget, method);
  }
  setSandboxPrototype(namespace, getSandboxPrototype(namespace, realmBudget), realmBudget);
  registerIntrinsicObject(realmBudget, namespace);
  return namespace;
}
