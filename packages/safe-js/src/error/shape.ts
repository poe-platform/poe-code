import type { BudgetName } from "../interp/budget.js";
import { internalSymbols } from "../interp/internal-symbols.js";

export class SandboxError extends Error {
  readonly code: "aborted" | "budgetExceeded" | "reentry";
  readonly budget?: BudgetName;
  readonly current?: number;
  readonly limit?: number;

  constructor(input: "aborted");
  constructor(input: "reentry");
  constructor(input: { budget: BudgetName; current: number; limit: number });
  constructor(
    input: "aborted" | "reentry" | { budget: BudgetName; current: number; limit: number }
  ) {
    super(
      input === "aborted"
        ? "aborted"
        : input === "reentry"
          ? "Sandbox object is already running."
          : `Sandbox budget exceeded for ${input.budget}: ${input.current} > ${input.limit}.`
    );
    this.name = "SandboxError";
    replaceErrorStack(this);

    if (input === "aborted") {
      this.code = "aborted";
      return;
    }

    if (input === "reentry") {
      this.code = "reentry";
      return;
    }

    this.code = "budgetExceeded";
    this.budget = input.budget;
    this.current = input.current;
    this.limit = input.limit;
  }
}

export type SnapshotValidationCode =
  | "budgetExceeded"
  | "danglingReference"
  | "duplicateId"
  | "invalidCycle"
  | "invalidState"
  | "invalidType"
  | "invalidValue"
  | "unknownTag"
  | "unsupportedVersion";

export class SnapshotValidationError extends Error {
  readonly code: SnapshotValidationCode;
  readonly path: string;

  constructor(code: SnapshotValidationCode, path: string, detail: string, readonly budget?: import("../interp/budget.js").BudgetName) {
    super(`Invalid snapshot at ${path}: ${detail}`);
    this.name = "SnapshotValidationError";
    this.code = code;
    this.path = path;
    replaceErrorStack(this);
  }
}

export type ErrorSourceSpan = {
  start: ErrorSourcePosition;
  end: ErrorSourcePosition;
};

export type ErrorSourcePosition = {
  line: number;
  column: number;
  offset: number;
};

const wrappedErrorCause = Symbol("wrappedErrorCause");
internalSymbols.add(wrappedErrorCause);

export const sandboxErrorNames = [
  "Error",
  "TypeError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "URIError",
  "EvalError",
  "AbortError",
  "AggregateError",
  "SuppressedError",
  "HarnessFailure"
] as const;

export type SandboxErrorName = (typeof sandboxErrorNames)[number];

export const sandboxErrorTypes = new WeakMap<object, SandboxErrorName>();
export const hostErrorData = new WeakMap<Error, Record<string, unknown>>();

export function formatErrorStack(
  name: string,
  message: string,
  stackFrames: readonly string[] = []
): string {
  const header = message.length === 0 ? name : `${name}: ${message}`;
  return [header, ...stackFrames].join("\n");
}

export function replaceErrorStack(
  error: { message: string; name: string; stack?: string },
  stackFrames: readonly string[] = []
): void {
  error.stack = formatErrorStack(error.name, error.message, stackFrames);
}

export function attachErrorSpan(error: object, span: ErrorSourceSpan | undefined): void {
  if (span === undefined || hasOwnProperty(error, "span")) {
    return;
  }

  Object.defineProperty(error, "span", {
    configurable: true,
    value: {start: {...span.start}, end: {...span.end}}
  });
}

export function attachErrorCause(error: object, cause: unknown): void {
  if (cause === undefined || hasOwnProperty(error, "cause")) {
    return;
  }

  Object.defineProperty(error, "cause", {
    configurable: true,
    value: cause
  });
}

export function attachWrappedErrorCause(error: object, cause: unknown): void {
  if (cause === undefined || wrappedErrorCause in error) {
    return;
  }

  Object.defineProperty(error, wrappedErrorCause, {
    configurable: true,
    value: cause
  });
}

export function materializeWrappedErrorCause(value: unknown): void {
  if (typeof value !== "object" || value === null || !(wrappedErrorCause in value)) {
    return;
  }

  attachErrorCause(value, (value as { [wrappedErrorCause]?: unknown })[wrappedErrorCause]);
}

export function readErrorSpan(value: unknown): ErrorSourceSpan | undefined {
  if (typeof value !== "object" || value === null || !hasOwnProperty(value, "span")) {
    return undefined;
  }

  const span = value.span;
  return isErrorSourceSpan(span) ? span : undefined;
}

export function readErrorCause(value: unknown): unknown {
  return typeof value === "object" && value !== null && hasOwnProperty(value, "cause")
    ? value.cause
    : undefined;
}

export function isErrorSourceSpan(value: unknown): value is ErrorSourceSpan {
  if (
    typeof value !== "object" ||
    value === null ||
    !hasOwnProperty(value, "start") ||
    !hasOwnProperty(value, "end")
  ) {
    return false;
  }

  return isErrorSourcePosition(value.start) && isErrorSourcePosition(value.end);
}

export function createSourceSpan(
  source: string,
  line: number,
  column: number,
  endLine: number,
  endColumn: number
): ErrorSourceSpan {
  const start = createSourcePosition(source, line, column);
  const rawEnd = createSourcePosition(source, endLine, endColumn);
  const end =
    rawEnd.offset > start.offset
      ? rawEnd
      : createSourcePositionFromOffset(source, Math.min(start.offset + 1, source.length));

  return { start, end };
}

export function describeThrownValue(value: unknown): string {
  if (value instanceof Error) {
    return value.message.length > 0 ? `${value.name}: ${value.message}` : value.name;
  }

  if (typeof value === "string") {
    return value;
  }

  if (
    value === undefined ||
    value === null ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint" ||
    typeof value === "symbol"
  ) {
    return String(value);
  }

  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? String(value) : serialized;
  } catch {
    return String(value);
  }
}

function isErrorSourcePosition(value: unknown): value is ErrorSourcePosition {
  return (
    typeof value === "object" &&
    value !== null &&
    hasOwnProperty(value, "line") &&
    typeof value.line === "number" &&
    hasOwnProperty(value, "column") &&
    typeof value.column === "number" &&
    hasOwnProperty(value, "offset") &&
    typeof value.offset === "number"
  );
}

function hasOwnProperty<Name extends PropertyKey>(
  value: object,
  name: Name
): value is Record<Name, unknown> {
  return Object.prototype.hasOwnProperty.call(value, name);
}

function createSourcePosition(source: string, line: number, column: number): ErrorSourcePosition {
  return createSourcePositionFromOffset(source, findSourceOffset(source, line, column));
}

function createSourcePositionFromOffset(source: string, offset: number): ErrorSourcePosition {
  let line = 1;
  let column = 1;

  for (let index = 0; index < offset; index += 1) {
    const character = source[index];
    if (character === "\r" || character === "\n" || character === "\u2028" || character === "\u2029") {
      if (character === "\r" && source[index + 1] === "\n" && index + 1 < offset) index += 1;
      line += 1;
      column = 1;
    } else {
      column += 1;
    }
  }

  return {
    column,
    line,
    offset
  };
}

function findSourceOffset(source: string, line: number, column: number): number {
  let currentLine = 1;
  let currentColumn = 1;

  for (let offset = 0; offset <= source.length; offset += 1) {
    if (currentLine === line && currentColumn === column) {
      return offset;
    }

    const character = source[offset];
    if (character === undefined) {
      return source.length;
    }

    if (character === "\r" || character === "\n" || character === "\u2028" || character === "\u2029") {
      if (character === "\r" && source[offset + 1] === "\n") offset += 1;
      currentLine += 1;
      currentColumn = 1;
    } else {
      currentColumn += 1;
    }
  }

  return source.length;
}
