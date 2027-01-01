import { Temporal as Backend } from "../../intl-data/dist/temporal-engine.js";
import {isFatalSandboxError, resumableBudgetErrors, type Budget} from "../budget.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import type { PropertyOperationState } from "../property-operation-state.js";
import { objectToPrimitive, sandboxNumber, type PrimitiveConversionState } from "../string-coercion.js";
import { validateTemporalOffset } from "../temporal-offset-validation.js";
import { parseTemporalTimeZoneString } from "../temporal-time-zone-string.js";
import { isSandboxTemporalZonedDateTime, temporalZonedDateTimeFields } from "../temporal-zoned-date-time.js";
import type { SandboxCallContext, SandboxValue } from "../values.js";
import type { TemporalCalendarState } from "./temporal-calendar-identifier.js";

export type TemporalFieldState = {
  phase: "get" | "convert" | "string" | "text" | "zone" | "done";
  current?: SandboxValue;
  property?: PropertyOperationState;
  conversion?: PrimitiveConversionState;
  cursor: number;
};

export type TemporalInputState<Fields = unknown> = {
  phase: string;
  index: number;
  cursor: number;
  normalized: Record<string, string | number>;
  fields?: Fields;
  source?: string;
  hasEra?: boolean;
  calendar?: TemporalCalendarState;
  field?: TemporalFieldState;
  settings?: Record<string, string>;
  result?: SandboxValue;
  lookup?: { value?: SandboxValue; depth?: number };
};

async function convertTemporalInputString(state: TemporalFieldState, budget: Budget, context?: SandboxCallContext): Promise<void> {
  if (state.phase === "convert") {
    if (state.current !== null && typeof state.current === "object")
      state.current = await objectToPrimitive(state.current, budget, context, new Set(), "string", false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
    if (typeof state.current === "symbol") throw new TypeError("Cannot convert a Symbol value to a string");
    if (typeof state.current === "function") throw new TypeError("Expected a sandbox value.");
    delete state.conversion;
    state.phase = "string";
  }
  if (state.phase === "string") {
    try {state.current = budget.allocateString(String(state.current));}
    catch (error) {
      const owner = context?.reflectionFrame?.state as unknown as (TemporalInputState & {input?: TemporalInputState}) | undefined;
      if ((owner?.field === state || owner?.input?.field === state) && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
      throw error;
    }
    state.phase = "done";
  }
}

export async function readTemporalInputField(input: SandboxValue, key: string, budget: Budget,
  context: SandboxCallContext | undefined, state: TemporalFieldState): Promise<string | number | undefined> {
  if (state.phase === "get") {
    state.current = await sandboxGetProperty(input, key, input, budget, context, undefined, state.property ??= {phase: "init"});
    delete state.property;
    state.phase = state.current === undefined ? "done" : "convert";
  }
  if (key === "era" && (state.phase === "convert" || state.phase === "string")) await convertTemporalInputString(state, budget, context);
  if (state.phase === "convert") {
    if (key === "timeZone") {
      if (isSandboxTemporalZonedDateTime(state.current)) {
        state.current = temporalZonedDateTimeFields(state.current).timeZone;
        state.phase = "done";
      } else {
        if (typeof state.current !== "string") throw new TypeError("Time zone must be a string or ZonedDateTime.");
        state.phase = "text";
      }
    } else if (key === "monthCode" || key === "offset") {
      if (state.current !== null && typeof state.current === "object")
        state.current = await objectToPrimitive(state.current, budget, context, new Set(), "string", false,
          state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined});
      if (typeof state.current !== "string") throw new TypeError(`${key} must be a string.`);
      state.phase = "text";
    } else {
      const number = Math.trunc(await sandboxNumber(state.current, budget, context, false,
        state.conversion ??= {phase: "exotic-get", index: 0, hook: undefined}));
      if (!Number.isFinite(number) || ((key === "day" || key === "month") && number <= 0))
        throw new RangeError(`Invalid Temporal ${key}.`);
      state.current = number === 0 ? 0 : number;
      state.phase = "done";
    }
    delete state.conversion;
  }
  if (state.phase === "text") {
    const text = state.current as string;
    while (state.cursor < text.length) { budget.visitNode(); state.cursor++; }
    if (key === "timeZone") state.current = new Backend.ZonedDateTime(0n, parseTemporalTimeZoneString(text)).timeZoneId;
    else if (key === "offset") validateTemporalOffset(text);
    else {
      const digits = text.slice(1, 3);
      if ((text.length !== 3 && !(text.length === 4 && text[3] === "L")) || text[0] !== "M" ||
          [...digits].some(char => char < "0" || char > "9") || (digits === "00" && text.length === 3))
        throw new RangeError("Invalid month code.");
    }
    state.phase = key === "timeZone" ? "zone" : "done";
    if (state.phase === "zone") state.cursor = 0;
  }
  if (state.phase === "zone") {
    try {budget.allocateString(state.current as string);}
    catch (error) {
      const owner = context?.reflectionFrame?.state as unknown as (TemporalInputState & {input?: TemporalInputState}) | undefined;
      if ((owner?.field === state || owner?.input?.field === state) && isFatalSandboxError(error) && error.budget === "stringLength") resumableBudgetErrors.add(error);
      throw error;
    }
    state.phase = "done";
  }
  return state.current as string | number | undefined;
}

export async function readTemporalInputOption(options: SandboxValue, key: string, budget: Budget,
  context: SandboxCallContext | undefined, state: TemporalFieldState): Promise<string | undefined> {
  if (state.phase === "get") {
    state.current = options === undefined ? undefined
      : await sandboxGetProperty(options, key, options, budget, context, undefined, state.property ??= {phase: "init"});
    delete state.property;
    state.phase = state.current === undefined ? "done" : "convert";
  }
  if (state.phase === "convert" || state.phase === "string") await convertTemporalInputString(state, budget, context);
  return state.current as string | undefined;
}
